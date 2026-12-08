package eu.kanade.tachiyomi.torrentutils.model

import java.net.URLEncoder

data class TorrentFile(
    val path: String,
    val indexFile: Int,
    val size: Long,
    private val torrentHash: String,
    private val trackers: List<String> = emptyList(),
) {
    fun toMagnetURI(): String {
        val tr = trackers.joinToString("") { "&tr=" + URLEncoder.encode(it, "UTF-8") }
        val name = URLEncoder.encode(path.substringAfterLast('/'), "UTF-8")
        return "magnet:?xt=urn:btih:$torrentHash&dn=$name$tr&index=$indexFile"
    }
}

data class TorrentInfo(
    val title: String,
    val files: List<TorrentFile>,
    val hash: String,
    val size: Long,
    val trackers: List<String> = emptyList(),
) {
    fun setTrackers(trackers: List<String>): TorrentInfo = TorrentInfo(title, files, hash, size, trackers)
}

class DeadTorrentException : Exception()
