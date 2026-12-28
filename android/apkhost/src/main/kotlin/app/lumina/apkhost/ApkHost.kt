package app.lumina.apkhost

/*
 * Lumina for Android: runs Aniyomi (anime) and Mihon/Tachiyomi (manga) extension APKs inside the app,
 * the way those apps do: the APK's code is loaded with a DexClassLoader whose parent is Lumina's own
 * class loader, which provides the extension API (eu.kanade.tachiyomi.*), OkHttp, Jsoup, RxJava, Injekt…
 *
 * It speaks the same JSON as the desktop bridge (aniyomi-bridge/…/Bridge.kt), and the call/result code
 * below is shared with it, so results have Lumina's shapes (src/types.ts) on every platform.
 *   {"op":"install","id":"…","url":"https://…/x.apk","sha256":"…"}   → info
 *   {"op":"info","id":"…"}                                          → { pkg, version, type, sources }
 *   {"op":"call","id":"…","lang":"en","method":"search","args":[…]} → result
 *   {"op":"uninstall","id":"…"}
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import android.app.Application
import android.content.pm.PackageManager
import dalvik.system.DexClassLoader
import eu.kanade.tachiyomi.AppModule
import eu.kanade.tachiyomi.animesource.AnimeSource
import eu.kanade.tachiyomi.animesource.AnimeSourceFactory
import eu.kanade.tachiyomi.animesource.model.AnimeFilter
import eu.kanade.tachiyomi.animesource.model.AnimeFilterList
import eu.kanade.tachiyomi.animesource.model.AnimesPage
import eu.kanade.tachiyomi.animesource.model.FetchType
import eu.kanade.tachiyomi.animesource.model.SAnime
import eu.kanade.tachiyomi.animesource.model.SEpisode
import eu.kanade.tachiyomi.animesource.model.Video
import eu.kanade.tachiyomi.animesource.online.AnimeHttpSource
import eu.kanade.tachiyomi.network.NetworkHelper
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import okhttp3.Request
import uy.kohesive.injekt.Injekt
import uy.kohesive.injekt.api.InjektScope
import uy.kohesive.injekt.api.get
import uy.kohesive.injekt.registry.default.DefaultRegistrar
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

private const val ANIME_FEATURE = "tachiyomi.animeextension"
private const val ANIME_CLASS = "tachiyomi.animeextension.class"
private const val MANGA_FEATURE = "tachiyomi.extension"
private const val MANGA_CLASS = "tachiyomi.extension.class"

/** A loaded APK: Aniyomi (anime sources) or Mihon/Tachiyomi (manga sources). */
internal class Loaded(
    val stamp: Long,
    val pkg: String,
    val version: String,
    val anime: List<AnimeHttpSource>,
    val manga: List<eu.kanade.tachiyomi.source.online.HttpSource>,
    val codeLoader: ClassLoader,
) {
    val isManga get() = manga.isNotEmpty()
}

private val loaded = ConcurrentHashMap<String, Loaded>()
/** One per APK, so a search doesn't wait until every other extension has been started. */
private val loadLocks = ConcurrentHashMap<String, Mutex>()

/** Titles and episode names seen so far, so ids can stay plain URLs. */
private val animeTitles = ConcurrentHashMap<String, String>()
private val episodeNames = ConcurrentHashMap<String, String>()
private val fetchTypes = ConcurrentHashMap<String, FetchType>()
private val bannerOf = ConcurrentHashMap<String, String>()

object ApkHost {
    private lateinit var app: Application
    private val dir by lazy { File(app.filesDir, "apkext").apply { mkdirs() } }
    private val ID = Regex("""^[\w.-]+$""")

    /** Once, at start: the services extensions ask Injekt for. */
    @JvmStatic
    @Synchronized
    fun init(application: Application) {
        if (::app.isInitialized) return
        app = application
        // A broken extension can throw on its own background threads (its coroutines, its OkHttp callbacks).
        // That must not close Lumina: log it and let that thread end. Crashes on the main thread still crash.
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            if (thread === android.os.Looper.getMainLooper().thread) {
                previous?.uncaughtException(thread, error)
            } else {
                android.util.Log.e("LuminaApk", "Ignored a crash on ${thread.name}", error)
            }
        }
        val secret = File(application.filesDir, "img-salt")
        runCatching {
            if (secret.length() == 0L) secret.writeText(java.util.UUID.randomUUID().toString())
            ImageServer.salt = secret.readText()
        }
        Injekt = InjektScope(DefaultRegistrar())
        Injekt.importModule(AppModule(application))
    }

    /** A manga page's address with the port the pictures are served on now (it changes with every start). */
    @JvmStatic
    fun nowImage(url: String): String = if (url.startsWith("http://127.0.0.1:") && "/img/" in url) "http://127.0.0.1:${ImageServer.port}/img/${url.substringAfter("/img/")}" else url

    internal fun apkFile(id: String): File {
        require(ID.matches(id)) { "Invalid extension id" }
        return File(dir, "$id.apk")
    }

    /** Handles one request (JSON) and answers with {"ok":true,"result":…} or {"ok":false,"error":"…"}. Blocks. */
    @JvmStatic
    fun handle(request: String): String = runBlocking {
        try {
            val req = Json.parseToJsonElement(request).jsonObject
            val id = req.str("id") ?: error("Missing extension id")
            val result: JsonElement = withTimeout(600_000) {
                when (req.str("op")) {
                    "install" -> install(id, req.str("url") ?: error("Missing link"), req.str("sha256"))
                    "info" -> info(apkFile(id).path)
                    "call" -> call(apkFile(id).path, req.str("lang"), req.str("method") ?: "", req["args"]?.jsonArray ?: JsonArray(emptyList()))
                    "rename" -> rename(id, req.str("to") ?: error("Missing new id"))
                    "uninstall" -> {
                        loaded.remove(apkFile(id).path)
                        apkFile(id).delete()
                        JsonNull
                    }
                    else -> error("Unknown op ${req.str("op")}")
                }
            }
            buildJsonObject {
                put("ok", true)
                put("result", result)
            }.toString()
        } catch (t: Throwable) {
            android.util.Log.w("LuminaApk", "request failed: ${request.take(200)}", t)
            val cause = generateSequence(t) { it.cause }.filterNot { it is rx.exceptions.OnErrorThrowable.OnNextValue }.last()
            buildJsonObject {
                put("ok", false)
                put("error", (cause.message ?: cause.javaClass.simpleName).take(500))
            }.toString()
        }
    }

    /** Downloads the APK, checks it, and only then replaces the installed copy. */
    private suspend fun install(id: String, url: String, sha256: String?): JsonElement {
        val dest = apkFile(id)
        val tmp = File(dir, "$id.${System.currentTimeMillis()}.part.apk")
        try {
            if (url.startsWith("http://") || url.startsWith("https://")) {
                val client = Injekt.get<NetworkHelper>().client
                client.newCall(Request.Builder().url(url).build()).execute().use { r ->
                    if (!r.isSuccessful) error("Download failed (HTTP ${r.code})")
                    tmp.outputStream().use { out -> r.body.byteStream().copyTo(out) }
                }
            } else {
                error("Unsupported link: $url")
            }
            if (!sha256.isNullOrBlank()) {
                val md = MessageDigest.getInstance("SHA-256")
                tmp.inputStream().use { s ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = s.read(buf)
                        if (n < 0) break
                        md.update(buf, 0, n)
                    }
                }
                val got = md.digest().joinToString("") { "%02x".format(it) }
                if (got != sha256.lowercase()) error("the download does not match the checksum in the repository")
            }
            // Check that it loads before it replaces anything.
            val result = info(tmp.path)
            // Built for a newer extension API: it would break the working version it replaces.
            if (dest.exists()) {
                val missing = missingApi(tmp, loaded[tmp.path]!!.codeLoader)
                if (missing.isNotEmpty()) error("this version needs a newer Lumina, so the one you have was kept (${missing.first().substringAfterLast('.')})")
            }
            loaded.remove(tmp.path)
            loaded.remove(dest.path)
            dest.delete()
            if (!tmp.renameTo(dest)) error("Could not save the extension")
            dest.setReadOnly()
            return result
        } finally {
            loaded.remove(tmp.path)
            tmp.delete()
        }
    }

    private fun rename(from: String, to: String): JsonElement {
        val a = apkFile(from)
        val b = apkFile(to)
        loaded.remove(a.path)
        loaded.remove(b.path)
        b.delete()
        if (!a.renameTo(b)) error("Could not save the extension")
        return JsonNull
    }

    internal suspend fun load(apkPath: String): Loaded {
        val apk = File(apkPath)
        if (!apk.isFile) error("The extension's file is missing. Reinstall it.")
        loaded[apkPath]?.takeIf { it.stamp == apk.lastModified() }?.let { return it }
        return loadLocks.computeIfAbsent(apkPath) { Mutex() }.withLock {
            loaded[apkPath]?.takeIf { it.stamp == apk.lastModified() }?.let { return@withLock it }
            // Android 14+ only loads code from read-only files.
            apk.setReadOnly()
            val pm = app.packageManager
            @Suppress("DEPRECATION")
            val info = pm.getPackageArchiveInfo(apkPath, PackageManager.GET_META_DATA or PackageManager.GET_CONFIGURATIONS)
                ?: error("This file isn't a valid APK")
            val appInfo = info.applicationInfo ?: error("This file isn't a valid APK")
            appInfo.sourceDir = apkPath
            appInfo.publicSourceDir = apkPath
            val features = info.reqFeatures.orEmpty().mapNotNull { it.name }
            val isManga = MANGA_FEATURE in features && ANIME_FEATURE !in features
            if (!isManga && ANIME_FEATURE !in features) error("This APK is not an Aniyomi or Mihon extension")
            val className = appInfo.metaData?.getString(if (isManga) MANGA_CLASS else ANIME_CLASS)
                ?: error("The APK names no source class")
            val loader = DexClassLoader(apkPath, null, null, ApkHost::class.java.classLoader)
            // Mihon extensions may list several classes separated by ";".
            val classNames = className.split(';').map { it.trim() }.filter { it.isNotEmpty() }
                .map { if (it.startsWith(".")) info.packageName + it else it }
            val instances = classNames.flatMap { name ->
                when (val inst = Class.forName(name, false, loader).getDeclaredConstructor().newInstance()) {
                    is AnimeSourceFactory -> inst.createSources()
                    is AnimeSource -> listOf(inst)
                    is eu.kanade.tachiyomi.source.SourceFactory -> inst.createSources()
                    is eu.kanade.tachiyomi.source.Source -> listOf(inst)
                    else -> error("Unknown source class ${inst.javaClass.name}")
                }
            }
            val anime = instances.filterIsInstance<AnimeHttpSource>()
            val manga = instances.filterIsInstance<eu.kanade.tachiyomi.source.online.HttpSource>()
            if (anime.isEmpty() && manga.isEmpty()) error("The extension has no online sources")
            Loaded(apk.lastModified(), info.packageName, info.versionName ?: "1.0", anime, manga, loader).also { loaded[apkPath] = it }
        }
    }
}

private fun JsonObject.str(k: String) = (this[k] as? JsonPrimitive)?.contentOrNull

private suspend fun load(apk: String) = ApkHost.load(apk)

/** Picks the source for a language: exact match, then "all", then English, then the first. */
private fun <S> pickBy(list: List<S>, lang: String?, langOf: (S) -> String): S =
    list.firstOrNull { langOf(it) == lang }
        ?: list.firstOrNull { langOf(it) == "all" }
        ?: list.firstOrNull { langOf(it) == "en" }
        ?: list.first()

private fun pick(l: Loaded, lang: String?): AnimeHttpSource = pickBy(l.anime, lang) { it.lang }

private suspend fun info(apk: String): JsonElement {
    val l = load(apk)
    return buildJsonObject {
        put("pkg", l.pkg)
        put("version", l.version)
        put("type", if (l.isManga) "manga" else "anime")
        put(
            "sources",
            buildJsonArray {
                val all = l.anime.map { listOf(it.id.toString(), it.name, it.lang, it.baseUrl) } +
                    l.manga.map { listOf(it.id.toString(), it.name, it.lang, it.baseUrl) }
                all.forEach { (id, name, lang, baseUrl) ->
                    add(
                        buildJsonObject {
                            put("id", id)
                            put("name", name)
                            put("lang", lang)
                            put("baseUrl", baseUrl)
                        },
                    )
                }
            },
        )
    }
}

// ───────────────────────── Calls ─────────────────────────

private suspend fun call(apk: String, lang: String?, method: String, args: JsonArray): JsonElement {
    val l = load(apk)
    if (l.isManga) return mangaCall(pickBy(l.manga, lang) { it.lang }, method, args)
    val src = pick(l, lang)
    fun arg(i: Int) = args.getOrNull(i)
    fun argStr(i: Int) = (arg(i) as? JsonPrimitive)?.contentOrNull ?: ""
    fun argInt(i: Int) = (arg(i) as? JsonPrimitive)?.intOrNull ?: 1
    return when (method) {
        "getPopular" -> page(src.getPopularAnime(argInt(0)))
        "getLatest" -> {
            if (!src.supportsLatest) error("${src.name} has no Latest list")
            page(src.getLatestUpdates(argInt(0)))
        }
        "search" -> {
            val filters = src.getFilterList()
            applyFilters(filters, arg(2) as? JsonObject)
            page(src.getSearchAnime(argInt(1), argStr(0), filters))
        }
        "getFilters" -> describeFilters(src.getFilterList())
        "getDetails" -> details(argStr(0), src.getAnimeDetails(anime(argStr(0))))
        "getEpisodes" -> episodes(episodeList(src, argStr(0)))
        "getStreams" -> if (argStr(2) == "first") firstStreams(src, argStr(0), argStr(1)) else streams(src, argStr(0), argStr(1))
        else -> error("Aniyomi extensions don't implement $method()")
    }
}

private fun anime(url: String) = SAnime.create().apply {
    this.url = url
    title = animeTitles[url] ?: ""
}

private fun page(p: AnimesPage) = buildJsonObject {
    put(
        "items",
        buildJsonArray {
            p.animes.forEach { a ->
                animeTitles[a.url] = a.title
                fetchTypes[a.url] = a.fetch_type
                add(
                    buildJsonObject {
                        put("id", a.url)
                        put("title", a.title)
                        a.thumbnail_url?.let { put("cover", it) }
                    },
                )
            }
        },
    )
    put("hasNextPage", p.hasNextPage)
}

private val STATUS = mapOf(
    SAnime.ONGOING to "RELEASING",
    SAnime.COMPLETED to "FINISHED",
    SAnime.PUBLISHING_FINISHED to "FINISHED",
    SAnime.CANCELLED to "CANCELLED",
    SAnime.ON_HIATUS to "HIATUS",
)

private fun details(id: String, a: SAnime): JsonObject {
    val title = runCatching { a.title }.getOrNull()?.takeIf { it.isNotBlank() } ?: animeTitles[id] ?: ""
    if (title.isNotBlank()) animeTitles[id] = title
    fetchTypes[id] = a.fetch_type
    a.background_url?.takeIf { it.isNotBlank() }?.let { bannerOf[id] = it }
    return buildJsonObject {
        put("id", id)
        put("title", title)
        runCatching { a.thumbnail_url }.getOrNull()?.let { put("cover", it) }
        bannerOf[id]?.let { put("banner", it) }
        a.description?.let { put("description", it) }
        val people = listOfNotNull(a.author, a.artist).flatMap { it.split(',') }.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        if (people.isNotEmpty()) put("studios", JsonArray(people.map(::JsonPrimitive)))
        a.genre?.let { g -> put("genres", JsonArray(g.split(',').map { it.trim() }.filter { it.isNotEmpty() }.map(::JsonPrimitive))) }
        STATUS[a.status]?.let { put("status", it) }
    }
}

private data class SeasonEpisode(val ep: SEpisode, val season: Int?)

/**
 * Episodes of an anime. lib 16 entries can list seasons (sub-entries) instead: those are flattened
 * into one list, each episode tagged with its season number, since Lumina has no season level.
 */
private suspend fun episodeList(src: AnimeHttpSource, url: String): List<SeasonEpisode> {
    val a = anime(url)
    val seasons = if (fetchTypes[url] == FetchType.Seasons) runCatching { src.getSeasonList(a) }.getOrNull() else null
    if (seasons.isNullOrEmpty()) return src.getEpisodeList(a).reversed().map { SeasonEpisode(it, null) }
    // A few at a time: one after the other took as many round trips as there are seasons.
    val gate = kotlinx.coroutines.sync.Semaphore(4)
    return kotlinx.coroutines.coroutineScope {
        seasons.take(30).mapIndexed { i, s ->
            async(kotlinx.coroutines.Dispatchers.IO) {
                gate.acquire()
                try {
                    val n = if (s.season_number > 0) s.season_number.toInt() else i + 1
                    runCatching { src.getEpisodeList(s) }.getOrDefault(emptyList()).reversed().map { SeasonEpisode(it, n) }
                } finally {
                    gate.release()
                }
            }
        }.awaitAll().flatten()
    }
}

private fun episodes(list: List<SeasonEpisode>) = buildJsonArray {
    // Aniyomi lists newest first; episodeList() already reversed it to ascending order.
    list.forEachIndexed { i, (e, season) ->
        episodeNames[e.url] = e.name
        add(
            buildJsonObject {
                put("id", e.url)
                put("number", if (e.episode_number > 0f) e.episode_number.toDouble() else (i + 1).toDouble())
                put("title", e.name)
                if (e.date_upload > 0) put("date", e.date_upload)
                season?.let { put("season", it) }
                e.preview_url?.takeIf { it.isNotBlank() }?.let { put("thumbnail", it) }
                e.summary?.takeIf { it.isNotBlank() }?.let { put("summary", it) }
                if (e.fillermark) put("filler", true)
            },
        )
    }
}

private fun isUnsupported(t: Throwable) = generateSequence(t) { it.cause }.any { it is UnsupportedOperationException }

/**
 * lib 16 extensions list hosters (servers) and resolve videos per hoster; older ones return videos
 * directly. Try hosters first and fall back. Hosters that fail are skipped so one dead server
 * doesn't hide the others.
 */
/** True when the extension's own classes override [name] (any signature) instead of inheriting ours. */
private fun overrides(src: AnimeHttpSource, vararg names: String): Boolean {
    var c: Class<*>? = src.javaClass
    while (c != null && c != AnimeHttpSource::class.java) {
        if (c.declaredMethods.any { it.name in names }) return true
        c = c.superclass
    }
    return false
}

/** "dub", "sub", "dual" (both in one video) or null when the server's label doesn't say. */
private val DUB_LABEL = Regex("""(?<![a-z])(?:eng(?:lish)?[ ._-]?)?dub(?:s|bed)?(?![a-z])|(?<![a-z])english audio(?![a-z])""")
private val SUB_LABEL = Regex("""(?<![a-z])(?:hard|soft|h|s|v)?[ ._-]?sub(?:s|bed|title[sd]?)?(?![a-z])|(?<![a-z])(?:raw|japanese audio)(?![a-z])""")
private val DUAL_LABEL = Regex("""(?<![a-z])(?:dual|multi)[ ._-]?audio(?![a-z])|(?<![a-z])sub(?:bed)? ?[&+/] ?dub(?:bed)?(?![a-z])|(?<![a-z])dub(?:bed)? ?[&+/] ?sub(?:bed)?(?![a-z])""")
private fun audioOf(label: String): String? {
    val q = label.lowercase()
    return when {
        DUAL_LABEL.containsMatchIn(q) -> "dual"
        DUB_LABEL.containsMatchIn(q) -> "dub"
        SUB_LABEL.containsMatchIn(q) -> "sub"
        else -> null
    }
}

/** The audio each video's server name gave, for videos whose own label doesn't say. */
private val hosterAudio = java.util.Collections.synchronizedMap(java.util.WeakHashMap<Video, String>())
private fun audioOf(v: Video): String? = audioOf(v.quality) ?: hosterAudio[v]

/** Links being collected right now, by source, episode and audio: the first good server's videos, before the rest is in. */
private val firstServers = ConcurrentHashMap<String, kotlinx.coroutines.CompletableDeferred<List<Video>>>()
private fun firstKey(src: AnimeHttpSource, ep: String, want: String) = "${src.id}|$want|$ep"

/**
 * The first server of a getStreams that is running, as soon as it has given the audio asked for in full quality. Starts
 * nothing itself; an empty list when there is no such server.
 */
private suspend fun firstStreams(src: AnimeHttpSource, ep: String, want: String): JsonArray {
    val key = firstKey(src, ep, want)
    val d = firstServers.computeIfAbsent(key) { kotlinx.coroutines.CompletableDeferred() }
    val list = kotlinx.coroutines.withTimeoutOrNull(30_000) { d.await() }
    if (list == null) firstServers.remove(key, d)
    return describe(src, list.orEmpty())
}

private suspend fun videosOf(src: AnimeHttpSource, ep: SEpisode, want: String): List<Video> {
    val key = firstKey(src, ep.url, want)
    val first = firstServers.computeIfAbsent(key) { kotlinx.coroutines.CompletableDeferred() }
    try {
        return videosOf(src, ep, want, first)
    } finally {
        first.complete(emptyList()) // nobody waits for longer than this takes
        firstServers.remove(key, first)
    }
}

private suspend fun videosOf(src: AnimeHttpSource, ep: SEpisode, want: String, first: kotlinx.coroutines.CompletableDeferred<List<Video>>): List<Video> {
    // Only extensions that implement the hoster API use it; the rest resolve videos per episode.
    if (!overrides(src, "getHosterList", "hosterListParse", "hosterListRequest")) return src.getVideoList(ep)
    val hosters = try {
        src.getHosterList(ep)
    } catch (t: Throwable) {
        if (!isUnsupported(t)) throw t
        return src.getVideoList(ep)
    }
    // All servers at once, each with its own time limit. Once one server has given videos, the others get a
    // short grace period and whatever has answered by then is used: the episode starts in a few seconds
    // instead of waiting on the slowest server (up to 25 s). (To begin with, the first good one will do: firstStreams.) Order is kept. While nothing has come in the audio
    // asked for (dub servers often answer after the sub ones), the others get longer: up to 15 s.
    val errors = java.util.Collections.synchronizedList(mutableListOf<Throwable>())
    val videos = kotlinx.coroutines.coroutineScope {
        val firstOk = kotlinx.coroutines.CompletableDeferred<Unit>()
        val got = java.util.concurrent.atomic.AtomicReferenceArray<List<Video>?>(hosters.size)
        fun soFar() = (0 until hosters.size).mapNotNull { got.get(it) }.flatten()
        val names = hosters.map { h -> runCatching { audioOf(h.hosterName) }.getOrNull() }
        val jobs = hosters.mapIndexed { i, h ->
            async(kotlinx.coroutines.Dispatchers.IO) {
                try {
                    (kotlinx.coroutines.withTimeoutOrNull(25_000) {
                        (h.videoList ?: src.getVideoList(h)).let { list ->
                            list.map { v ->
                                async(kotlinx.coroutines.Dispatchers.IO) {
                                    if (v.initialized || !v.videoUrl.isNullOrBlank()) v else runCatching { src.resolveVideo(v) }.getOrNull()
                                }
                            }.awaitAll().filterNotNull()
                        }
                    } ?: emptyList()).also { list ->
                        names[i]?.let { a -> list.forEach { v -> hosterAudio[v] = a } }
                        got.set(i, list)
                        if (list.isNotEmpty()) firstOk.complete(Unit)
                        val mine = list.filter { v -> audioOf(v).let { a -> want.isEmpty() || a == want || a == "dual" } }
                        if (mine.any { FULL_HD.containsMatchIn(it.quality) }) first.complete(mine)
                    }
                } catch (t: Throwable) {
                    if (t is kotlinx.coroutines.CancellationException) throw t
                    errors += t
                    emptyList()
                }
            }
        }
        val all = async { jobs.awaitAll() }
        kotlinx.coroutines.selects.select<Unit> {
            all.onAwait { }
            firstOk.onAwait { }
        }
        if (!all.isCompleted && want.isNotEmpty()) {
            // Labels in use, but not the one asked for yet (or a server named after it still working): wait on.
            fun missing(): Boolean {
                val have = soFar().map { audioOf(it) }
                if (have.any { it == want || it == "dual" }) return false
                return have.any { it != null } || names.any { it == want }
            }
            kotlinx.coroutines.withTimeoutOrNull(15_000) {
                while (!all.isCompleted && missing()) kotlinx.coroutines.delay(100)
            }
        }
        // Only one server so far: a little longer, so there's another to fall back on if it turns out slow.
        if (!all.isCompleted) {
            kotlinx.coroutines.withTimeoutOrNull(3_000) { all.await() }
            fun servers() = (0 until hosters.size).count { i ->
                got.get(i).orEmpty().any { v -> audioOf(v).let { a -> a == null || a == "dual" || want.isEmpty() || a == want } }
            }
            if (!all.isCompleted && servers() < 2) kotlinx.coroutines.withTimeoutOrNull(5_000) {
                while (!all.isCompleted && servers() < 2) kotlinx.coroutines.delay(100)
            }
        }
        jobs.forEach { it.cancel() }
        all.cancel()
        soFar()
    }
    if (videos.isEmpty() && errors.isNotEmpty()) throw errors.first()
    return videos
}

private val FULL_HD = Regex("""(?<!\d)(?:1080|1440|2160)p?(?!\d)|(?<![a-z0-9])4k(?![a-z])""", RegexOption.IGNORE_CASE)
private val HLS_URL = Regex("""m3u8|/hls/|playlist""", RegexOption.IGNORE_CASE)
private val FILE_URL = Regex("""\.(mp4|mkv|webm|mov|avi)(\?|#|$)""", RegexOption.IGNORE_CASE)

/** "hls" or "mp4". The URL usually says; otherwise peek at the first bytes for an HLS playlist header. */
private fun streamType(src: AnimeHttpSource, url: String, headers: okhttp3.Headers): String {
    if (HLS_URL.containsMatchIn(url)) return "hls"
    if (FILE_URL.containsMatchIn(url) || !url.startsWith("http")) return "mp4"
    return runCatching {
        val req = okhttp3.Request.Builder().url(url).headers(headers).header("Range", "bytes=0-31").build()
        src.client.newBuilder().callTimeout(4, java.util.concurrent.TimeUnit.SECONDS).build()
            .newCall(req).execute().use { r ->
                val ct = r.header("Content-Type").orEmpty().lowercase()
                val head = r.body.source().let { s -> if (s.request(7)) s.peek().readUtf8(7) else "" }
                if (head.startsWith("#EXTM3U") || "mpegurl" in ct) "hls" else "mp4"
            }
    }.getOrDefault("mp4")
}

private suspend fun streams(src: AnimeHttpSource, episodeUrl: String, want: String): JsonArray {
    val ep = SEpisode.create().apply {
        url = episodeUrl
        name = episodeNames[episodeUrl] ?: ""
    }
    return describe(src, videosOf(src, ep, want))
}

private suspend fun describe(src: AnimeHttpSource, videos: List<Video>): JsonArray {
    val resolved = kotlinx.coroutines.coroutineScope {
        videos.map { v ->
            async(kotlinx.coroutines.Dispatchers.IO) {
                val url = v.videoUrl?.takeIf { it.isNotBlank() }
                    ?: runCatching { src.getVideoUrl(v) }.getOrNull()?.takeIf { it.isNotBlank() }
                url?.let { v to it }
            }
        }.awaitAll().filterNotNull()
    }
    val types = kotlinx.coroutines.coroutineScope {
        resolved.map { (v, url) -> async(kotlinx.coroutines.Dispatchers.IO) { streamType(src, url, v.headers ?: src.headers) } }.awaitAll()
    }
    return buildJsonArray {
        for ((i, pair) in resolved.withIndex()) {
            val (v, url) = pair
            val headers = v.headers ?: src.headers
            add(
                buildJsonObject {
                    put("url", url)
                    put("type", types[i])
                    put("quality", v.quality)
                    audioOf(v)?.let { put("audio", it) }
                    put("headers", buildJsonObject { headers.forEach { (k, value) -> put(k, value) } })
                    // Opening / ending times the source knows for this exact video (they line up with it,
                    // unlike crowd-sourced times taken from another cut of the episode).
                    val marks = runCatching { v.timestamps }.getOrNull().orEmpty()
                        .filter { it.end > it.start && it.start >= 0 }
                        .mapNotNull { t ->
                            val kind = when (t.type) {
                                eu.kanade.tachiyomi.animesource.model.ChapterType.Opening,
                                eu.kanade.tachiyomi.animesource.model.ChapterType.MixedOp -> "op"
                                eu.kanade.tachiyomi.animesource.model.ChapterType.Ending -> "ed"
                                eu.kanade.tachiyomi.animesource.model.ChapterType.Recap -> "recap"
                                else -> {
                                    val n = t.name.lowercase()
                                    when {
                                        Regex("""\b(op|opening|intro)\b""").containsMatchIn(n) -> "op"
                                        Regex("""\b(ed|ending|outro|credits)\b""").containsMatchIn(n) -> "ed"
                                        Regex("""\brecap\b""").containsMatchIn(n) -> "recap"
                                        else -> null
                                    }
                                }
                            }
                            kind?.let { t to it }
                        }
                    if (marks.isNotEmpty()) {
                        put(
                            "skips",
                            buildJsonArray {
                                marks.forEach { (t, kind) ->
                                    add(buildJsonObject { put("type", kind); put("start", t.start); put("end", t.end) })
                                }
                            },
                        )
                    }
                    // Sound that comes next to the picture: without it the episode is silent.
                    if (v.audioTracks.isNotEmpty()) {
                        put(
                            "audioTracks",
                            buildJsonArray {
                                v.audioTracks.forEach { t ->
                                    add(buildJsonObject { put("url", t.url); put("label", t.lang); put("lang", t.lang) })
                                }
                            },
                        )
                    }
                    put(
                        "subtitles",
                        buildJsonArray {
                            v.subtitleTracks.forEach { t ->
                                add(
                                    buildJsonObject {
                                        put("url", t.url)
                                        put("label", t.lang)
                                        put("lang", t.lang)
                                    },
                                )
                            }
                        },
                    )
                },
            )
        }
    }
}

// ───────────────────────── Filters ─────────────────────────
// Lumina filters are flat: select / toggle / text, keyed by string. Aniyomi filters are a tree,
// so each one gets a key from its position: "3" for a top-level filter, "3.5" for a group item.

private fun describeFilters(list: AnimeFilterList): JsonArray = buildJsonArray {
    fun opt(value: String, label: String) = buildJsonObject {
        put("value", value)
        put("label", label)
    }
    fun one(key: String, f: AnimeFilter<*>, prefix: String) {
        val label = if (prefix.isEmpty()) f.name else "$prefix: ${f.name}"
        when (f) {
            is AnimeFilter.Select<*> -> add(
                buildJsonObject {
                    put("key", key)
                    put("label", label)
                    put("type", "select")
                    put("options", JsonArray(f.values.mapIndexed { i, v -> opt("$i", v.toString()) }))
                    put("default", "${f.state}")
                },
            )
            is AnimeFilter.Text -> add(
                buildJsonObject {
                    put("key", key)
                    put("label", label)
                    put("type", "text")
                    put("default", f.state)
                },
            )
            is AnimeFilter.CheckBox -> add(
                buildJsonObject {
                    put("key", key)
                    put("label", label)
                    put("type", "toggle")
                    put("default", f.state)
                },
            )
            is AnimeFilter.TriState -> add(
                buildJsonObject {
                    put("key", key)
                    put("label", label)
                    put("type", "select")
                    put("options", JsonArray(listOf(opt("", "Any"), opt("1", "Include"), opt("2", "Exclude"))))
                    put("default", if (f.state == 0) "" else "${f.state}")
                },
            )
            is AnimeFilter.Sort -> add(
                buildJsonObject {
                    put("key", key)
                    put("label", label)
                    put("type", "select")
                    put(
                        "options",
                        JsonArray(
                            listOf(opt("", "Default")) + f.values.flatMapIndexed { i, v -> listOf(opt("$i:d", "$v ↓"), opt("$i:a", "$v ↑")) },
                        ),
                    )
                    put("default", f.state?.let { "${it.index}:${if (it.ascending) "a" else "d"}" } ?: "")
                },
            )
            is AnimeFilter.Group<*> -> f.state.forEachIndexed { j, child ->
                if (child is AnimeFilter<*>) one("$key.$j", child, f.name)
            }
            else -> Unit // Header, Separator
        }
    }
    list.forEachIndexed { i, f -> one("$i", f, "") }
}

@Suppress("UNCHECKED_CAST")
private fun applyFilters(list: AnimeFilterList, values: JsonObject?) {
    if (values == null) return
    for ((key, raw) in values) {
        val v = raw as? JsonPrimitive ?: continue
        val path = key.split('.').map { it.toIntOrNull() ?: -1 }
        var f: Any? = list.getOrNull(path[0])
        for (idx in path.drop(1)) f = ((f as? AnimeFilter.Group<*>)?.state)?.getOrNull(idx)
        when (f) {
            is AnimeFilter.Select<*> -> v.contentOrNull?.toIntOrNull()?.let { (f as AnimeFilter<Int>).state = it }
            is AnimeFilter.TriState -> f.state = v.contentOrNull?.toIntOrNull() ?: 0
            is AnimeFilter.Text -> f.state = v.contentOrNull ?: ""
            is AnimeFilter.CheckBox -> f.state = v.booleanOrNull ?: (v.contentOrNull == "true")
            is AnimeFilter.Sort -> {
                val s = v.contentOrNull.orEmpty()
                val i = s.substringBefore(':').toIntOrNull()
                f.state = if (i == null) null else AnimeFilter.Sort.Selection(i, s.endsWith(":a"))
            }
        }
    }
}
