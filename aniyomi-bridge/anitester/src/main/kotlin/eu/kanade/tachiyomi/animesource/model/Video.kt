package eu.kanade.tachiyomi.animesource.model

import android.net.Uri
import eu.kanade.tachiyomi.network.ProgressListener
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.Headers
import rx.subjects.Subject

@Serializable
data class Track(val url: String, val lang: String)

@Serializable
data class VideoDto(
    val url: String = "",
    val quality: String = "",
    val videoUrl: String? = null,
    val headers: JsonObject? = null,
    val subtitleTracks: List<Track> = emptyList(),
    val isWorking: Boolean = false,
) {
    constructor(video: Video) : this(
        video.url,
        video.quality,
        video.videoUrl,
        video.headers?.run {
            map { it.first to JsonPrimitive(it.second) }
                .toMap()
                .let { JsonObject(it) }
        },
        video.subtitleTracks,
        video.isWorking,
    )
}

/**
 * Supports both extension APIs (Lumina):
 * - lib 16 (primary constructor): videoUrl, videoTitle, resolution, … internalData, initialized.
 * - lib 12–14 (secondary constructors): url, quality, videoUrl, headers, subtitle/audio tracks.
 * The JVM signatures of the getters (getUrl, getQuality, getVideoUrl, getVideoTitle…) match both.
 */
@Suppress("LongParameterList")
open class Video(
    videoUrl: String = "",
    val videoTitle: String = "",
    val resolution: Int? = null,
    val bitrate: Int? = null,
    val headers: Headers? = null,
    val preferred: Boolean = false,
    val subtitleTracks: List<Track> = emptyList(),
    val audioTracks: List<Track> = emptyList(),
    val timestamps: List<TimeStamp> = emptyList(),
    val mpvArgs: List<Pair<String, String>> = emptyList(),
    val ffmpegStreamArgs: List<Pair<String, String>> = emptyList(),
    val ffmpegVideoArgs: List<Pair<String, String>> = emptyList(),
    val internalData: String = "",
    var initialized: Boolean = false,
) : ProgressListener {
    var videoUrl: String? = videoUrl

    /** lib 12–14: the page URL the video was found on. */
    val url: String get() = internalData

    /** lib 12–14 name of [videoTitle]. */
    val quality: String get() = videoTitle

    var isWorking: Boolean = false

    constructor(
        url: String = "",
        quality: String = "",
        videoUrl: String? = null,
        headers: Headers? = null,
        // "url", "language-label-2", "url2", "language-label-2"
        subtitleTracks: List<Track> = emptyList(),
        audioTracks: List<Track> = emptyList(),
    ) : this(
        videoUrl = videoUrl ?: "",
        videoTitle = quality,
        headers = headers,
        subtitleTracks = subtitleTracks,
        audioTracks = audioTracks,
        internalData = url,
    )

    @Suppress("UNUSED_PARAMETER")
    constructor(
        url: String,
        quality: String,
        videoUrl: String?,
        uri: Uri? = null,
        headers: Headers? = null,
    ) : this(url, quality, videoUrl, headers, emptyList(), emptyList())

    // ───── Data-class API (extensions-lib 16 declares Video as a data class) ─────
    // Extensions call copy(...) and componentN(); these match the data-class signatures exactly.

    @Suppress("LongParameterList")
    fun copy(
        videoUrl: String = this.videoUrl ?: "",
        videoTitle: String = this.videoTitle,
        resolution: Int? = this.resolution,
        bitrate: Int? = this.bitrate,
        headers: Headers? = this.headers,
        preferred: Boolean = this.preferred,
        subtitleTracks: List<Track> = this.subtitleTracks,
        audioTracks: List<Track> = this.audioTracks,
        timestamps: List<TimeStamp> = this.timestamps,
        mpvArgs: List<Pair<String, String>> = this.mpvArgs,
        ffmpegStreamArgs: List<Pair<String, String>> = this.ffmpegStreamArgs,
        ffmpegVideoArgs: List<Pair<String, String>> = this.ffmpegVideoArgs,
        internalData: String = this.internalData,
        initialized: Boolean = this.initialized,
    ): Video = Video(
        videoUrl, videoTitle, resolution, bitrate, headers, preferred, subtitleTracks, audioTracks,
        timestamps, mpvArgs, ffmpegStreamArgs, ffmpegVideoArgs, internalData, initialized,
    ).also { it.isWorking = isWorking }

    operator fun component1(): String = videoUrl ?: ""
    operator fun component2(): String = videoTitle
    operator fun component3(): Int? = resolution
    operator fun component4(): Int? = bitrate
    operator fun component5(): Headers? = headers
    operator fun component6(): Boolean = preferred
    operator fun component7(): List<Track> = subtitleTracks
    operator fun component8(): List<Track> = audioTracks
    operator fun component9(): List<TimeStamp> = timestamps
    operator fun component10(): List<Pair<String, String>> = mpvArgs
    operator fun component11(): List<Pair<String, String>> = ffmpegStreamArgs
    operator fun component12(): List<Pair<String, String>> = ffmpegVideoArgs
    operator fun component13(): String = internalData
    operator fun component14(): Boolean = initialized

    override fun equals(other: Any?): Boolean =
        this === other || (other is Video && other.videoUrl == videoUrl && other.videoTitle == videoTitle &&
            other.resolution == resolution && other.bitrate == bitrate && other.headers == headers &&
            other.internalData == internalData)

    override fun hashCode(): Int = listOf(videoUrl, videoTitle, resolution, bitrate, internalData).hashCode()

    override fun toString(): String = "Video(videoTitle=$videoTitle, videoUrl=$videoUrl, resolution=$resolution)"

    @Transient
    @Volatile
    var status: Int = 0
        set(value) {
            field = value
            statusSubject?.onNext(value)
            statusCallback?.invoke(this)
        }

    @Transient
    @Volatile
    var progress: Int = 0
        set(value) {
            progressSubject?.onNext(value)
            field = value
            statusCallback?.invoke(this)
        }

    @Transient
    @Volatile
    var totalBytesDownloaded: Long = 0L

    @Transient
    @Volatile
    var totalContentLength: Long = 0L

    @Transient
    @Volatile
    var bytesDownloaded: Long = 0L
        set(value) {
            totalBytesDownloaded += if (value < field) {
                value
            } else {
                value - field
            }
            field = value
            statusCallback?.invoke(this)
        }

    @Transient
    private var statusSubject: Subject<Int, Int>? = null

    @Transient
    private var progressSubject: Subject<Int, Int>? = null

    @Transient
    private var statusCallback: ((Video) -> Unit)? = null

    override fun update(bytesRead: Long, contentLength: Long, done: Boolean) {
        bytesDownloaded = bytesRead
        if (contentLength > totalContentLength) {
            totalContentLength = contentLength
        }
        val newProgress = if (totalContentLength > 0) {
            (100 * totalBytesDownloaded / totalContentLength).toInt()
        } else {
            -1
        }
        if (progress != newProgress) progress = newProgress
    }

    fun setStatusSubject(subject: Subject<Int, Int>?) {
        this.statusSubject = subject
    }

    fun setProgressSubject(subject: Subject<Int, Int>?) {
        this.progressSubject = subject
    }

    fun setStatusCallback(f: ((Video) -> Unit)?) {
        statusCallback = f
    }

    companion object {
        const val QUEUE = 0
        const val LOAD_VIDEO = 1
        const val DOWNLOAD_IMAGE = 2
        const val READY = 3
        const val ERROR = 4
    }
}
