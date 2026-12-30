package app.lumina.apkhost

/*
 * Lumina bridge, manga half: runs Mihon / Tachiyomi manga extension APKs.
 * Results use Lumina's shapes (src/types.ts): ExtPage, ExtDetails, ExtChapter, ExtPageImage, ExtFilter.
 *
 * Page images are served by a small local HTTP server (ImageServer) that loads each image through the
 * extension's own OkHttp client, so its headers, cookies and image interceptors (some sites scramble
 * images and the extension unscrambles them in an interceptor) all apply, as they do in Mihon.
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import eu.kanade.tachiyomi.source.model.Filter
import eu.kanade.tachiyomi.source.model.FilterList
import eu.kanade.tachiyomi.source.model.MangasPage
import eu.kanade.tachiyomi.source.model.Page
import eu.kanade.tachiyomi.source.model.SChapter
import eu.kanade.tachiyomi.source.model.SManga
import eu.kanade.tachiyomi.source.online.HttpSource
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import java.io.BufferedOutputStream
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.Collections
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

private val mangaTitles = ConcurrentHashMap<String, String>()
private val chapterNames = ConcurrentHashMap<String, String>()

/** extensions-lib 1.6 memos (the extension's own per-entry data), so later calls get them back. */
private val mangaMemos = ConcurrentHashMap<String, kotlinx.serialization.json.JsonObject>()
private val chapterMemos = ConcurrentHashMap<String, kotlinx.serialization.json.JsonObject>()

internal suspend fun mangaCall(src: HttpSource, method: String, args: JsonArray): JsonElement {
    fun arg(i: Int) = args.getOrNull(i)
    fun argStr(i: Int) = (arg(i) as? JsonPrimitive)?.contentOrNull ?: ""
    fun argInt(i: Int) = (arg(i) as? JsonPrimitive)?.intOrNull ?: 1
    return when (method) {
        "getPopular" -> mangaPage(src, src.getPopularManga(argInt(0)))
        "getLatest" -> {
            if (!src.supportsLatest) error("${src.name} has no Latest list")
            mangaPage(src, src.getLatestUpdates(argInt(0)))
        }
        "search" -> {
            val filters = src.getFilterList()
            applyMangaFilters(filters, arg(2) as? JsonObject)
            mangaPage(src, src.getSearchManga(argInt(1), argStr(0), filters))
        }
        "getFilters" -> describeMangaFilters(src.getFilterList())
        // getMangaUpdate covers both lib 1.6 extensions (which override it) and older ones (default).
        "getDetails" -> mangaDetails(src, argStr(0), src.getMangaUpdate(manga(argStr(0)), emptyList(), true, false).manga())
        "getChapters" -> chapters(src.getMangaUpdate(manga(argStr(0)), emptyList(), false, true).chapters())
        "getPages" -> pages(src, argStr(0))
        else -> error("Mihon extensions don't implement $method()")
    }
}

internal val MANGA_METHODS = listOf("getPopular", "getLatest", "search", "getFilters", "getDetails", "getChapters", "getPages")

private fun manga(url: String) = SManga.create().apply {
    this.url = url
    title = mangaTitles[url] ?: ""
    mangaMemos[url]?.let { memo = it }
}

/** Headers covers need (Referer, User-Agent): many manga CDNs refuse requests without them. */
private fun coverHeaders(src: HttpSource) = buildJsonObject { src.headers.forEach { (k, v) -> put(k, v) } }

private fun mangaPage(src: HttpSource, p: MangasPage) = buildJsonObject {
    val headers = coverHeaders(src)
    put(
        "items",
        buildJsonArray {
            p.mangas.forEach { m ->
                val title = runCatching { m.title }.getOrDefault("")
                mangaTitles[m.url] = title
                runCatching { m.memo }.getOrNull()?.takeIf { it.isNotEmpty() }?.let { mangaMemos[m.url] = it }
                add(
                    buildJsonObject {
                        put("id", m.url)
                        put("title", title)
                        m.thumbnail_url?.takeIf { it.isNotBlank() }?.let {
                            put("cover", it)
                            put("coverHeaders", headers)
                        }
                    },
                )
            }
        },
    )
    put("hasNextPage", p.hasNextPage)
}

private val MANGA_STATUS = mapOf(
    SManga.ONGOING to "RELEASING",
    SManga.COMPLETED to "FINISHED",
    SManga.PUBLISHING_FINISHED to "FINISHED",
    SManga.CANCELLED to "CANCELLED",
    SManga.ON_HIATUS to "HIATUS",
    SManga.DROPPED to "CANCELLED",
    SManga.UPCOMING to "NOT_YET_RELEASED",
)

private fun mangaDetails(src: HttpSource, id: String, m: SManga): JsonObject {
    val title = runCatching { m.title }.getOrNull()?.takeIf { it.isNotBlank() } ?: mangaTitles[id] ?: ""
    if (title.isNotBlank()) mangaTitles[id] = title
    runCatching { m.memo }.getOrNull()?.takeIf { it.isNotEmpty() }?.let { mangaMemos[id] = it }
    return buildJsonObject {
        put("id", id)
        put("title", title)
        m.thumbnail_url?.takeIf { it.isNotBlank() }?.let {
            put("cover", it)
            put("coverHeaders", coverHeaders(src))
        }
        m.description?.let { put("description", it) }
        val authors = listOfNotNull(m.author, m.artist).flatMap { it.split(',') }.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        if (authors.isNotEmpty()) put("authors", JsonArray(authors.map(::JsonPrimitive)))
        // Some extensions put several in one entry, separated by commas.
        m.genres.flatMap { it.split(',') }.map { it.trim() }.filter { it.isNotEmpty() }.takeIf { it.isNotEmpty() }
            ?.let { g -> put("genres", JsonArray(g.map(::JsonPrimitive))) }
        MANGA_STATUS[m.status]?.let { put("status", it) }
    }
}

private val CHAPTER_NO = Regex("""(?:ch(?:apter)?\.?|#)\s*(\d+(?:\.\d+)?)""", RegexOption.IGNORE_CASE)
private val VOLUME_NO = Regex("""\bvol(?:ume)?\.?\s*(\d+)""", RegexOption.IGNORE_CASE)

private fun chapters(list: List<SChapter>) = buildJsonArray {
    // Mihon lists newest first; Lumina wants reading order.
    val asc = list.reversed()
    asc.forEachIndexed { i, c ->
        val name = runCatching { c.name }.getOrDefault("")
        chapterNames[c.url] = name
        runCatching { c.memo }.getOrNull()?.takeIf { it.isNotEmpty() }?.let { chapterMemos[c.url] = it }
        val number = c.chapter_number.takeIf { it >= 0f }?.toDouble()
            ?: CHAPTER_NO.find(name)?.groupValues?.get(1)?.toDoubleOrNull()
            ?: (i + 1).toDouble()
        add(
            buildJsonObject {
                put("id", c.url)
                put("number", number)
                put("title", name)
                VOLUME_NO.find(name)?.groupValues?.get(1)?.toIntOrNull()?.let { put("volume", it) }
                c.scanlator?.takeIf { it.isNotBlank() }?.let { put("group", it) }
                if (c.date_upload > 0) put("date", c.date_upload)
            },
        )
    }
}

private suspend fun pages(src: HttpSource, chapterUrl: String): JsonArray {
    val ch = SChapter.create().apply {
        url = chapterUrl
        name = chapterNames[chapterUrl] ?: ""
        chapterMemos[chapterUrl]?.let { memo = it }
    }
    val list = src.getPageList(ch)
    if (list.isEmpty()) error("This chapter has no pages")
    return buildJsonArray {
        ImageServer.register(src, chapterUrl, list).forEach { u -> add(buildJsonObject { put("url", u) }) }
    }
}

// ───────────────────────── Filters (Mihon types) ─────────────────────────

private fun describeMangaFilters(list: FilterList): JsonArray = buildJsonArray {
    fun opt(value: String, label: String) = buildJsonObject {
        put("value", value)
        put("label", label)
    }
    fun field(key: String, label: String, type: String, start: Any?, options: List<JsonObject>? = null) = buildJsonObject {
        put("key", key)
        put("label", label)
        put("type", type)
        if (start is Boolean) put("default", start) else put("default", "${start ?: ""}")
        options?.let { put("options", JsonArray(it)) }
    }
    fun one(key: String, f: Filter<*>, prefix: String) {
        val label = if (prefix.isEmpty()) f.name else "$prefix: ${f.name}"
        when (f) {
            is Filter.Select<*> -> add(field(key, label, "select", f.state, f.values.mapIndexed { i, v -> opt("$i", v.toString()) }))
            is Filter.Text -> add(field(key, label, "text", f.state))
            is Filter.CheckBox -> add(field(key, label, "toggle", f.state))
            is Filter.TriState -> add(field(key, label, "select", if (f.state == 0) "" else f.state, listOf(opt("", "Any"), opt("1", "Include"), opt("2", "Exclude"))))
            is Filter.Sort -> add(
                field(
                    key,
                    label,
                    "select",
                    f.state?.let { "${it.index}:${if (it.ascending) "a" else "d"}" },
                    listOf(opt("", "Default")) + f.values.flatMapIndexed { i, v -> listOf(opt("$i:d", "$v ↓"), opt("$i:a", "$v ↑")) },
                ),
            )
            is Filter.Group<*> -> f.state.forEachIndexed { j, child -> if (child is Filter<*>) one("$key.$j", child, f.name) }
            else -> Unit
        }
    }
    list.forEachIndexed { i, f -> one("$i", f, "") }
}

@Suppress("UNCHECKED_CAST")
private fun applyMangaFilters(list: FilterList, values: JsonObject?) {
    if (values == null) return
    for ((key, raw) in values) {
        val v = raw as? JsonPrimitive ?: continue
        val path = key.split('.').map { it.toIntOrNull() ?: -1 }
        var f: Any? = list.getOrNull(path[0])
        for (idx in path.drop(1)) f = ((f as? Filter.Group<*>)?.state)?.getOrNull(idx)
        when (f) {
            is Filter.Select<*> -> v.contentOrNull?.toIntOrNull()?.let { (f as Filter<Int>).state = it }
            is Filter.TriState -> f.state = v.contentOrNull?.toIntOrNull() ?: 0
            is Filter.Text -> f.state = v.contentOrNull ?: ""
            is Filter.CheckBox -> f.state = v.booleanOrNull ?: (v.contentOrNull == "true")
            is Filter.Sort -> {
                val s = v.contentOrNull.orEmpty()
                val i = s.substringBefore(':').toIntOrNull()
                f.state = if (i == null) null else Filter.Sort.Selection(i, s.endsWith(":a"))
            }
        }
    }
}

// ───────────────────────── Image server ─────────────────────────

/**
 * Serves manga page images on 127.0.0.1 through the extension's client. Each page gets an unguessable path that is
 * the same every time (made with this installation's secret), so pages kept on disk are found again after a restart;
 * the newest few thousand are known. Requests from anything but loopback are refused.
 */
internal object ImageServer {
    private class Entry(val src: HttpSource, val page: Page)

    private val entries: MutableMap<String, Entry> = Collections.synchronizedMap(
        object : LinkedHashMap<String, Entry>(256, 0.75f, true) {
            override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Entry>?) = size > 4000
        },
    )
    /** Chapters whose pages are known: an unknown page of one of these doesn't exist (any more). */
    private val chapters: MutableSet<String> = Collections.newSetFromMap(ConcurrentHashMap())

    /** This installation's secret, set at start. */
    @Volatile var salt: String = UUID.randomUUID().toString()
    private val pool = Executors.newFixedThreadPool(12) { r -> Thread(r, "lumina-img").apply { isDaemon = true } }

    val port: Int by lazy {
        val server = ServerSocket(0, 64, InetAddress.getByName("127.0.0.1")) // Android's loopback default is ::1; the URLs say 127.0.0.1
        Thread({
            while (true) {
                val s = runCatching { server.accept() }.getOrNull() ?: continue
                pool.execute { runCatching { serve(s) }; runCatching { s.close() } }
            }
        }, "lumina-img-accept").apply { isDaemon = true }.start()
        server.localPort
    }

    private fun hash(s: String) = java.security.MessageDigest.getInstance("SHA-256").digest("$salt|$s".toByteArray()).joinToString("") { "%02x".format(it) }

    fun register(src: HttpSource, chapterUrl: String, pages: List<Page>): List<String> {
        val chapter = hash("${src.id}|$chapterUrl").take(16)
        val urls = pages.mapIndexed { i, page ->
            // Without the host: sites hand out another picture server every time.
            val at = page.imageUrl?.substringAfter("://")?.substringAfter('/').orEmpty()
            val token = chapter + hash("${src.id}|$chapterUrl|$i|${page.url}|$at").take(32)
            entries[token] = Entry(src, page)
            "http://127.0.0.1:$port/img/$token"
        }
        if (chapters.size > 500) chapters.clear()
        chapters += chapter
        return urls
    }

    /** The page behind an address. After a restart the reader can ask before the chapter's list is in: then it's waited for. */
    private fun find(token: String): Entry? {
        val end = System.currentTimeMillis() + 15_000
        while (true) {
            entries[token]?.let { return it }
            if (token.length != 48 || token.take(16) in chapters || System.currentTimeMillis() > end) return entries[token]
            Thread.sleep(60)
        }
    }

    private fun readLine(input: InputStream): String? {
        val sb = StringBuilder()
        while (true) {
            val b = input.read()
            if (b < 0) return if (sb.isEmpty()) null else sb.toString()
            if (b == '\n'.code) return sb.toString().trimEnd('\r')
            sb.append(b.toChar())
            if (sb.length > 8192) return null
        }
    }

    private fun serve(s: Socket) {
        s.soTimeout = 60_000
        val input = s.getInputStream()
        val requestLine = readLine(input) ?: return
        while (true) {
            val h = readLine(input) ?: break
            if (h.isEmpty()) break
        }
        val out = BufferedOutputStream(s.getOutputStream(), 64 * 1024)
        fun head(code: Int, reason: String, headers: Map<String, String>) {
            val sb = StringBuilder("HTTP/1.1 $code $reason\r\n")
            headers.forEach { (k, v) -> sb.append(k).append(": ").append(v).append("\r\n") }
            sb.append("Connection: close\r\nAccess-Control-Allow-Origin: *\r\n\r\n")
            out.write(sb.toString().toByteArray(Charsets.ISO_8859_1))
        }
        fun fail(code: Int, msg: String) {
            val body = msg.toByteArray()
            head(code, "Error", mapOf("Content-Type" to "text/plain; charset=utf-8", "Content-Length" to body.size.toString()))
            out.write(body)
            out.flush()
        }
        val parts = requestLine.split(' ')
        val token = parts.getOrNull(1)?.removePrefix("/img/")?.substringBefore('?')
        val entry = if (parts.firstOrNull() == "GET") token?.let { find(it) } else null
        if (entry == null) return fail(404, "Unknown page")
        var begun = false
        try {
            val page = entry.page
            runBlocking {
                // Pages that only have the reader page's URL resolve their image URL now, on demand.
                if (page.imageUrl.isNullOrBlank()) page.imageUrl = entry.src.getImageUrl(page)
                entry.src.getImage(page)
            }.use { r ->
                val type = r.header("Content-Type")?.takeIf { it.startsWith("image/") } ?: "image/jpeg"
                // Without a length nobody could tell a page that broke off from a whole one: read to its end first.
                val all = if (r.body.contentLength() < 0) r.body.bytes() else null
                val len = all?.size?.toLong() ?: r.body.contentLength()
                begun = true
                head(
                    200,
                    "OK",
                    buildMap {
                        put("Content-Type", type)
                        put("Cache-Control", "private, max-age=86400")
                        put("Content-Length", len.toString())
                    },
                )
                if (all != null) out.write(all) else r.body.byteStream().use { it.copyTo(out, 64 * 1024) }
                out.flush()
            }
        } catch (t: Throwable) {
            System.err.println("[bridge] image failed: ${t.message}")
            // Part of the picture is out: anything written now would become part of it (a page gone green and shifted).
            // Closed short of its length, it's asked for again.
            if (!begun) runCatching { fail(502, t.message ?: t.javaClass.simpleName) }
        }
    }
}
