package eu.kanade.tachiyomi.torrentutils

import eu.kanade.tachiyomi.torrentutils.model.DeadTorrentException
import eu.kanade.tachiyomi.torrentutils.model.TorrentFile
import eu.kanade.tachiyomi.torrentutils.model.TorrentInfo
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.security.MessageDigest
import java.time.Duration

/**
 * Torrent helpers. Lumina has no torrent engine: torrents are described as magnet links, one per file,
 * which players that understand magnets (or debrid services) can use. A magnet link is read directly; a
 * .torrent link is downloaded and its metadata read, so each file gets its own entry.
 */
object TorrentUtils {
    private val http: HttpClient by lazy {
        HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NORMAL).connectTimeout(Duration.ofSeconds(15)).build()
    }

    fun getTorrentInfo(url: String, title: String): TorrentInfo {
        if (url.startsWith("magnet:", ignoreCase = true)) return fromMagnet(url, title)
        val bytes = runCatching {
            val req = HttpRequest.newBuilder(URI(url)).timeout(Duration.ofSeconds(30))
                .header("User-Agent", "Mozilla/5.0").GET().build()
            val res = http.send(req, HttpResponse.BodyHandlers.ofByteArray())
            if (res.statusCode() !in 200..299) throw DeadTorrentException()
            res.body()
        }.getOrElse { throw DeadTorrentException() }
        return fromTorrent(bytes, title)
    }

    private fun fromMagnet(url: String, title: String): TorrentInfo {
        val hash = Regex("xt=urn:btih:([a-zA-Z0-9]+)").find(url)?.groupValues?.get(1)?.lowercase()
            ?: throw DeadTorrentException()
        val trackers = Regex("[?&]tr=([^&]+)").findAll(url).map { java.net.URLDecoder.decode(it.groupValues[1], "UTF-8") }.toList()
        val name = Regex("[?&]dn=([^&]+)").find(url)?.let { java.net.URLDecoder.decode(it.groupValues[1], "UTF-8") } ?: title
        return TorrentInfo(title, listOf(TorrentFile(name, 0, 0L, hash, trackers)), hash, 0L, trackers)
    }

    private fun fromTorrent(bytes: ByteArray, title: String): TorrentInfo {
        val parser = Bencode(bytes)
        val root = runCatching { parser.read() as Map<*, *> }.getOrElse { throw DeadTorrentException() }
        val (start, end) = parser.infoSpan ?: throw DeadTorrentException()
        val hash = MessageDigest.getInstance("SHA-1").digest(bytes.copyOfRange(start, end)).joinToString("") { "%02x".format(it) }
        val info = root["info"] as? Map<*, *> ?: throw DeadTorrentException()
        val trackers = buildList {
            (root["announce"] as? ByteArray)?.let { add(String(it)) }
            (root["announce-list"] as? List<*>)?.forEach { tier -> (tier as? List<*>)?.forEach { (it as? ByteArray)?.let { b -> add(String(b)) } } }
        }.distinct()
        val name = (info["name"] as? ByteArray)?.let { String(it) } ?: title
        val files = (info["files"] as? List<*>)?.mapIndexedNotNull { i, f ->
            val m = f as? Map<*, *> ?: return@mapIndexedNotNull null
            val path = (m["path"] as? List<*>)?.joinToString("/") { String(it as ByteArray) } ?: return@mapIndexedNotNull null
            TorrentFile("$name/$path", i, (m["length"] as? Long) ?: 0L, hash, trackers)
        } ?: listOf(TorrentFile(name, 0, (info["length"] as? Long) ?: 0L, hash, trackers))
        return TorrentInfo(title, files, hash, files.sumOf { it.size }, trackers)
    }

    /** A minimal bencode reader; it remembers where the top-level "info" dictionary lies, for the info hash. */
    private class Bencode(private val b: ByteArray) {
        private var p = 0
        private var depth = 0
        var infoSpan: Pair<Int, Int>? = null

        fun read(): Any = when (b[p].toInt().toChar()) {
            'i' -> { p++; val e = indexOf('e'); val v = String(b, p, e - p).toLong(); p = e + 1; v }
            'l' -> { p++; depth++; val l = ArrayList<Any>(); while (b[p].toInt().toChar() != 'e') l += read(); p++; depth--; l }
            'd' -> {
                p++; depth++
                val m = LinkedHashMap<String, Any>()
                while (b[p].toInt().toChar() != 'e') {
                    val k = String(read() as ByteArray)
                    val s = p
                    m[k] = read()
                    if (depth == 1 && k == "info") infoSpan = s to p
                }
                p++; depth--; m
            }
            else -> { val c = indexOf(':'); val n = String(b, p, c - p).toInt(); p = c + 1; val v = b.copyOfRange(p, p + n); p += n; v }
        }

        private fun indexOf(ch: Char): Int {
            var i = p
            while (b[i].toInt().toChar() != ch) i++
            return i
        }
    }
}
