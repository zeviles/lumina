package anitester.bridge

/*
 * Lumina bridge: runs Aniyomi extension APKs for the Lumina desktop app.
 *
 * Protocol: one JSON object per line.
 *   stdin  {"id":1,"op":"info","apk":"C:/…/x.apk"}
 *          {"id":2,"op":"call","apk":"…","lang":"en","method":"search","args":["naruto",1,{}]}
 *   stdout {"id":1,"ok":true,"result":…}  or  {"id":1,"ok":false,"error":"…"}
 * Everything else the JVM prints (logs, extension output) goes to stderr, so stdout stays clean.
 *
 * Results use Lumina's extension shapes (see src/types.ts): ExtPage, ExtDetails, ExtEpisode, ExtStream, ExtFilter.
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import anitester.initApplication
import anitester.util.PackageTools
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
import okhttp3.Cookie
import okhttp3.HttpUrl.Companion.toHttpUrl
import uy.kohesive.injekt.Injekt
import uy.kohesive.injekt.api.get
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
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
import java.io.File
import java.io.PrintStream
import java.net.URI
import java.net.URLClassLoader
import java.nio.file.FileSystems
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.concurrent.ConcurrentHashMap

private lateinit var out: PrintStream
private val outLock = Any()

/** A loaded APK: Aniyomi (anime sources) or Mihon/Tachiyomi (manga sources). */
private class Loaded(
    val stamp: Long,
    val pkg: String,
    val version: String,
    val anime: List<AnimeHttpSource>,
    val manga: List<eu.kanade.tachiyomi.source.online.HttpSource>,
    val loader: URLClassLoader,
) {
    val isManga get() = manga.isNotEmpty()
}

private val loaded = ConcurrentHashMap<String, Loaded>()
/** One per APK, so a search doesn't wait until every other extension has been started. */
private val loadLocks = ConcurrentHashMap<String, Mutex>()

/** Turning an APK into a jar takes a lot of memory: one at a time. */
private val convertLock = Mutex()

/** Titles and episode names seen so far, so ids can stay plain URLs. */
private val animeTitles = ConcurrentHashMap<String, String>()
private val episodeNames = ConcurrentHashMap<String, String>()
private val fetchTypes = ConcurrentHashMap<String, FetchType>()
private val bannerOf = ConcurrentHashMap<String, String>()

fun main(args: Array<String>) {
    if (args.firstOrNull() == "patchstubs") {
        StubPatcher.run(java.io.File(args[1]), java.io.File(args[2]))
        return
    }
    if (args.firstOrNull() == "linkcheck") {
        AndroidStubs.install()
        initApplication()
        LinkCheck.run(java.io.File(args[1]), java.io.File(args[2]))
        System.exit(0)
    }
    // scripts/check-sandbox.mjs: runs a class like an extension's, to see what it can reach.
    if (args.firstOrNull() == "guardcheck") {
        Guard.install()
        URLClassLoader(arrayOf(java.io.File(args[1]).toURI().toURL()), Loaded::class.java.classLoader)
            .loadClass("Evil").getMethod("main", Array<String>::class.java).invoke(null, args.drop(2).toTypedArray())
        return
    }
    // Keep stdout for protocol replies only.
    out = PrintStream(java.io.FileOutputStream(java.io.FileDescriptor.out), true, "UTF-8")
    System.setOut(System.err)
    System.getenv("LUMINA_IMG_SALT")?.takeIf { it.isNotBlank() }?.let { ImageServer.salt = it }
    Guard.install() // before any extension's code runs
    // Java forgets a site's address after 30 s; asking again takes up to a second on a slow line.
    java.security.Security.setProperty("networkaddress.cache.ttl", "600")
    java.security.Security.setProperty("networkaddress.cache.negative.ttl", "30")
    AndroidStubs.install() // before anything loads android.view.View
    initApplication()
    Host.send = ::reply
    // WebViews run in hidden Lumina windows (see HostWebView).
    android.webkit.WebViewBackend.factory = { HostWebView(it) }
    reply(
        buildJsonObject {
            put("id", 0)
            put("ok", true)
            put("result", "ready")
        },
    )

    val reader = System.`in`.bufferedReader(Charsets.UTF_8)
    runBlocking(Dispatchers.IO) {
        while (true) {
            val line = reader.readLine() ?: break
            if (line.isBlank()) continue
            // Lumina answering one of our own requests (see Host).
            if (line.startsWith("{\"host\"")) {
                runCatching { Host.answer(Json.parseToJsonElement(line).jsonObject) }
                continue
            }
            if (line.startsWith("{\"wv\"")) {
                launch { runCatching { HostWebView.dispatch(Json.parseToJsonElement(line).jsonObject, ::reply) } }
                continue
            }
            launch { handle(line) }
        }
    }
    System.exit(0)
}

private fun reply(obj: JsonObject) {
    synchronized(outLock) { out.println(obj.toString()) }
}

/** Cookies of a site you visited in Lumina's browser (a login, a passed check), for its extension's requests. */
private fun saveCookies(req: JsonObject): JsonElement {
    val url = (req.str("url") ?: error("Missing url")).toHttpUrl()
    val cookies = (req["cookies"]?.jsonArray ?: JsonArray(emptyList())).mapNotNull { e ->
        val c = e.jsonObject
        runCatching {
            Cookie.Builder()
                .name(c.str("name")!!)
                .value(c.str("value") ?: "")
                .domain((c.str("domain") ?: url.host).removePrefix("."))
                .path(c.str("path") ?: "/")
                .apply {
                    c.str("expires")?.toDoubleOrNull()?.let { expiresAt((it * 1000).toLong()) }
                    if (c.str("secure") == "true") secure()
                    if (c.str("httpOnly") == "true") httpOnly()
                }.build()
        }.getOrNull()
    }
    Injekt.get<NetworkHelper>().cookies.addAll(url, cookies)
    return JsonPrimitive(cookies.size)
}

private suspend fun handle(line: String) {
    var id: JsonElement = JsonNull
    try {
        val req = Json.parseToJsonElement(line).jsonObject
        id = req["id"] ?: JsonNull
        val apk = req.str("apk") ?: error("Missing apk path")
        Guard.allow(java.io.File(apk).absoluteFile.parentFile)
        val result: JsonElement = // Lumina keeps the real deadline (it pauses it while a Cloudflare window is open).
        withTimeout(600_000) {
            when (req.str("op")) {
                "info" -> info(apk)
                "call" -> call(apk, req.str("lang"), req.str("method") ?: "", req["args"]?.jsonArray ?: JsonArray(emptyList()))
                "cookies" -> saveCookies(req)
                "connect" -> connect(apk, req.str("lang"))
                "unload" -> {
                    // Closing the loader releases the jar file, so Windows lets Lumina replace or delete it.
                    loaded.remove(apk)?.loader?.close()
                    JsonNull
                }
                else -> error("Unknown op ${req.str("op")}")
            }
        }
        reply(
            buildJsonObject {
                put("id", id)
                put("ok", true)
                put("result", result)
            },
        )
    } catch (t: Throwable) {
        System.err.println("[bridge] request failed: ${line.take(200)}")
        t.printStackTrace()
        // The innermost cause, skipping RxJava's "OnError while emitting onNext value" note, which it
        // appends as the last cause and which hides the real error.
        val cause = generateSequence(t) { it.cause }.filterNot { it is rx.exceptions.OnErrorThrowable.OnNextValue }.last()
        val msg = (cause.message ?: cause.javaClass.simpleName).take(500)
        reply(
            buildJsonObject {
                put("id", id)
                put("ok", false)
                put("error", msg)
            },
        )
    }
}

/**
 * Opens the connection to a source's site, so the first search on it doesn't wait for that (and for Java to load its
 * network code: 3 s on a fresh start). Extensions share this client's connections. Without the interceptors: a site
 * with a check in front of it must not start one now.
 */
private suspend fun connect(apk: String, lang: String?): JsonElement {
    val l = load(apk)
    val base = if (l.isManga) pickBy(l.manga, lang) { it.lang }.baseUrl else pick(l, lang).baseUrl
    val client = Injekt.get<NetworkHelper>().client.newBuilder()
        .apply { interceptors().clear() }
        .callTimeout(10, java.util.concurrent.TimeUnit.SECONDS)
        .build()
    val ua = Injekt.get<NetworkHelper>().defaultUserAgentProvider()
    runCatching { client.newCall(okhttp3.Request.Builder().url(base).header("User-Agent", ua).head().build()).execute().close() }
    return JsonNull
}

private fun JsonObject.str(k: String) = (this[k] as? JsonPrimitive)?.contentOrNull

// ───────────────────────── Loading ─────────────────────────

private suspend fun load(apkPath: String): Loaded {
    val apk = File(apkPath)
    if (!apk.isFile) error("APK not found: $apkPath")
    loaded[apkPath]?.takeIf { it.stamp == apk.lastModified() }?.let { return it }
    return loadLocks.computeIfAbsent(apkPath) { Mutex() }.withLock {
        loaded[apkPath]?.takeIf { it.stamp == apk.lastModified() }?.let { return@withLock it }
        loaded.remove(apkPath)?.loader?.close() // the APK changed: drop the old copy
        val info = PackageTools.getPackageInfo(apk.absolutePath)
        val features = info.reqFeatures.orEmpty().map { it.name }
        val isManga = PackageTools.MANGA_EXTENSION_FEATURE in features && PackageTools.EXTENSION_FEATURE !in features
        if (!isManga && PackageTools.EXTENSION_FEATURE !in features) {
            error("This APK is not an Aniyomi or Mihon extension")
        }
        val classKey = if (isManga) PackageTools.MANGA_METADATA_SOURCE_CLASS else PackageTools.METADATA_SOURCE_CLASS
        val className = info.applicationInfo.metaData.getString(classKey) ?: error("The APK names no source class")
        // Converted jars are cached next to the APK and rebuilt when the APK changes. The ".v2" marks
        // jars that have stack-map frames (Frames.kt); older caches are ignored and rebuilt.
        val jar = File(apk.parentFile, "${apk.nameWithoutExtension}.v7.jar")
        if (!jar.isFile || jar.lastModified() < apk.lastModified()) convertLock.withLock {
            File(apk.parentFile, "${apk.nameWithoutExtension}.jar").delete()
            File(apk.parentFile, "${apk.nameWithoutExtension}.v2.jar").delete()
            File(apk.parentFile, "${apk.nameWithoutExtension}.v3.jar").delete()
            File(apk.parentFile, "${apk.nameWithoutExtension}.v4.jar").delete()
            File(apk.parentFile, "${apk.nameWithoutExtension}.v5.jar").delete()
            File(apk.parentFile, "${apk.nameWithoutExtension}.v6.jar").delete()
            val tmp = File(apk.parentFile, "${apk.nameWithoutExtension}.jar.tmp").also { it.delete() }
            PackageTools.dex2jar(apk, tmp)
            copyAssets(apk, tmp)
            addFrames(tmp, apk)
            Files.move(tmp.toPath(), jar.toPath(), StandardCopyOption.REPLACE_EXISTING)
        }
        val loader = URLClassLoader(arrayOf(jar.toURI().toURL()), Loaded::class.java.classLoader)
        // Mihon extensions may list several classes separated by ";".
        val classNames = className.split(';').map { it.trim() }.filter { it.isNotEmpty() }
            .map { if (it.startsWith(".")) info.packageName + it else it }
        val instances = try {
            classNames.flatMap { name ->
                when (val inst = Class.forName(name, false, loader).getDeclaredConstructor().newInstance()) {
                    is AnimeSourceFactory -> inst.createSources()
                    is AnimeSource -> listOf(inst)
                    is eu.kanade.tachiyomi.source.SourceFactory -> inst.createSources()
                    is eu.kanade.tachiyomi.source.Source -> listOf(inst)
                    else -> error("Unknown source class ${inst.javaClass.name}")
                }
            }
        } catch (t: Throwable) {
            loader.close()
            throw t
        }
        val anime = instances.filterIsInstance<AnimeHttpSource>()
        val manga = instances.filterIsInstance<eu.kanade.tachiyomi.source.online.HttpSource>()
        if (anime.isEmpty() && manga.isEmpty()) {
            loader.close()
            error("The extension has no online sources")
        }
        Loaded(apk.lastModified(), info.packageName, info.versionName ?: "1.0", anime, manga, loader).also { loaded[apkPath] = it }
    }
}

/**
 * Copies the APK's non-code files into the converted jar: assets/ (read with getResourceAsStream("/assets/…"))
 * and the Java resources libraries keep at the root (Rhino's messages, ServiceLoader files…). Android-only
 * files and the APK's signature files (which would make the JVM reject the unsigned jar) stay out.
 */
internal fun copyAssets(apk: File, jar: File) {
    val skip = Regex("""^(classes\d*\.dex|AndroidManifest\.xml|resources\.arsc|res/.*|lib/.*|kotlin/.*\.kotlin_builtins|META-INF/(MANIFEST\.MF|.*\.(SF|RSA|DSA|EC))|.*\.class)$""", RegexOption.IGNORE_CASE)
    runCatching {
        FileSystems.newFileSystem(URI("jar:${apk.toURI()}!/"), emptyMap<String, String>()).use { apkFs ->
            FileSystems.newFileSystem(URI("jar:${jar.toURI()}!/"), emptyMap<String, String>()).use { jarFs ->
                Files.walk(apkFs.getPath("/")).forEach { f ->
                    val name = f.toString().removePrefix("/")
                    if (name.isEmpty() || Files.isDirectory(f) || skip.matches(name)) return@forEach
                    runCatching {
                        val dest = jarFs.getPath("/").resolve(name)
                        if (Files.exists(dest)) return@runCatching // never replace converted code
                        dest.parent?.let { Files.createDirectories(it) }
                        Files.copy(f, dest)
                    }
                }
            }
        }
    }
}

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
        put("missing", JsonArray(missingApi(java.io.File(apk), l.loader).map(::JsonPrimitive)))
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
