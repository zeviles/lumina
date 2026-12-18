// Mihon / Tachiyomi manga models (extensions-lib 1.4 to 1.7). Constructors and members match the real
// library, since compiled extensions call them by exact signature.
package eu.kanade.tachiyomi.source.model

import android.net.Uri
import eu.kanade.tachiyomi.network.ProgressListener
import kotlinx.serialization.json.JsonObject
import java.io.Serializable

sealed class Filter<T>(val name: String, var state: T) {
    open class Header(name: String) : Filter<Any>(name, 0)
    open class Separator(name: String = "") : Filter<Any>(name, 0)
    abstract class Select<V>(name: String, val values: Array<V>, state: Int = 0) : Filter<Int>(name, state)
    abstract class Text(name: String, state: String = "") : Filter<String>(name, state)
    abstract class CheckBox(name: String, state: Boolean = false) : Filter<Boolean>(name, state)
    abstract class TriState(name: String, state: Int = STATE_IGNORE) : Filter<Int>(name, state) {
        fun isIgnored() = state == STATE_IGNORE
        fun isIncluded() = state == STATE_INCLUDE
        fun isExcluded() = state == STATE_EXCLUDE

        companion object {
            const val STATE_IGNORE = 0
            const val STATE_INCLUDE = 1
            const val STATE_EXCLUDE = 2
        }
    }
    abstract class Group<V>(name: String, state: List<V>) : Filter<List<V>>(name, state)
    abstract class Sort(name: String, val values: Array<String>, state: Selection? = null) :
        Filter<Sort.Selection?>(name, state) {
        data class Selection(val index: Int, val ascending: Boolean)
    }

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is Filter<*>) return false
        return name == other.name && state == other.state
    }

    override fun hashCode(): Int = 31 * name.hashCode() + (state?.hashCode() ?: 0)
}

data class FilterList(val list: List<Filter<*>>) : List<Filter<*>> by list {
    constructor(vararg fs: Filter<*>) : this(if (fs.isNotEmpty()) fs.asList() else emptyList())
}

data class MangasPage(val mangas: List<SManga>, val hasNextPage: Boolean)

/**
 * extensions-lib 1.6: details and chapters fetched together (HttpSource.getMangaUpdate). Since 1.7 the parts are
 * suspend functions; the old constructor and getters stay for extensions built before.
 */
class SMangaUpdate(
    val manga: suspend () -> SManga,
    val chapters: suspend () -> List<SChapter>,
    val related: (suspend () -> List<SManga>)? = null,
) {
    private var legacyManga: SManga? = null
    private var legacyChapters: List<SChapter>? = null

    constructor(
        manga: SManga,
        chapters: List<SChapter>,
        related: List<SManga>? = null,
    ) : this({ manga }, { chapters }, related?.let { list -> suspend { list } }) {
        legacyManga = manga
        legacyChapters = chapters
    }

    constructor(
        manga: SManga,
        chapters: suspend () -> List<SChapter>,
        related: (suspend () -> List<SManga>)? = null,
    ) : this({ manga }, chapters, related)

    @Deprecated("Use the constructor with related instead", level = DeprecationLevel.HIDDEN)
    constructor(manga: SManga, chapters: List<SChapter>) : this(manga, chapters, null)

    @Deprecated("Use the suspend API instead", level = DeprecationLevel.HIDDEN)
    @JvmName("getManga")
    fun getMangaLegacy(): SManga = legacyManga ?: error("Made by a newer extension")

    @Deprecated("Use the suspend API instead", level = DeprecationLevel.HIDDEN)
    @JvmName("getChapters")
    fun getChaptersLegacy(): List<SChapter> = legacyChapters ?: error("Made by a newer extension")
}

enum class UpdateStrategy {
    ALWAYS_UPDATE,
    ONLY_FETCH_ONCE,
}

interface SManga : Serializable {
    var url: String
    var title: String
    var artist: String?
    var author: String?
    var description: String?

    /** The same list as [genres], joined with ", ". */
    var genre: String?
    var status: Int
    var thumbnail_url: String?
    var update_strategy: UpdateStrategy
    var initialized: Boolean

    /** extensions-lib 1.6: the extension's own data for this entry, kept between calls. */
    var memo: JsonObject

    // extensions-lib 1.7
    var altTitles: List<String>
    var banner: String?
    var language: String?
    var originalLanguage: String?
    var contentRating: ContentRating?
    var rating: Rating?
    var genres: List<String>
    var externalLinks: List<ExternalLink>
    var extraInfo: List<ExtraInfo>
    var trackers: Map<Tracker, String>
    var stats: Stats
    var readingMode: ReadingMode?

    fun copy() = create().also {
        it.url = url
        it.title = title
        it.artist = artist
        it.author = author
        it.description = description
        it.genres = genres
        it.status = status
        it.thumbnail_url = thumbnail_url
        it.update_strategy = update_strategy
        it.initialized = initialized
        it.memo = memo
        it.altTitles = altTitles
        it.banner = banner
        it.language = language
        it.originalLanguage = originalLanguage
        it.contentRating = contentRating
        it.rating = rating
        it.externalLinks = externalLinks
        it.extraInfo = extraInfo
        it.trackers = trackers
        it.stats = stats
        it.readingMode = readingMode
    }

    class Rating(val score: Int, val votes: Int? = null) : Serializable
    class ExternalLink(val label: String, val url: String, val language: String? = null) : Serializable
    class ExtraInfo(val label: String, val value: String) : Serializable
    data class Stats(val views: Long? = null, val likes: Long? = null, val followers: Long? = null) : Serializable

    enum class Tracker {
        AniList,
        Bangumi,
        Comick,
        Hikka,
        Kitsu,
        MangaBaka,
        MangaUpdates,
        MyAnimeList,
        Shikimori,
        AnimePlanet,
        NovelUpdates,
    }

    enum class ContentRating { Everyone, Teen, Mature, Adults }

    enum class ReadingMode { RightToLeft, LeftToRight, LongStrip }

    companion object {
        const val UNKNOWN = 0
        const val ONGOING = 1
        const val COMPLETED = 2
        const val LICENSED = 3
        const val PUBLISHING_FINISHED = 4
        const val CANCELLED = 5
        const val ON_HIATUS = 6
        const val DROPPED = 7
        const val UPCOMING = 8

        fun create(): SManga = SMangaImpl()
    }
}

class SMangaImpl : SManga {
    override lateinit var url: String
    override var title: String = ""
    override var artist: String? = null
    override var author: String? = null
    override var description: String? = null
    override var genre: String?
        get() = genres.joinToString().ifEmpty { null }
        set(value) {
            genres = value.orEmpty().split(", ").map { it.trim() }.filterNot { it.isBlank() }.distinct()
        }
    override var status: Int = 0
    override var thumbnail_url: String? = null
    override var update_strategy = UpdateStrategy.ALWAYS_UPDATE
    override var initialized: Boolean = false
    override var memo: JsonObject = JsonObject(emptyMap())
    override var altTitles: List<String> = emptyList()
    override var banner: String? = null
    override var language: String? = null
    override var originalLanguage: String? = null
    override var contentRating: SManga.ContentRating? = null
    override var rating: SManga.Rating? = null
    override var genres: List<String> = emptyList()
    override var externalLinks: List<SManga.ExternalLink> = emptyList()
    override var extraInfo: List<SManga.ExtraInfo> = emptyList()
    override var trackers: Map<SManga.Tracker, String> = emptyMap()
    override var stats: SManga.Stats = SManga.Stats()
    override var readingMode: SManga.ReadingMode? = null
}

interface SChapter : Serializable {
    var url: String
    var name: String
    var date_upload: Long

    /** The same value as [number]. */
    var chapter_number: Float

    /** The same list as [scanlators], joined with ", ". */
    var scanlator: String?

    /** extensions-lib 1.6: the extension's own data for this chapter, kept between calls. */
    var memo: JsonObject

    // extensions-lib 1.7
    var thumbnail: Thumbnail?
    var volume: String?
    var number: String?
    var scanlators: List<String>
    var language: String?
    var contentAccess: ContentAccess
    var note: String?
    var stats: Stats
    var hasMusic: Boolean

    fun copyFrom(other: SChapter) {
        name = other.name
        url = other.url
        date_upload = other.date_upload
        number = other.number
        scanlators = other.scanlators
        memo = other.memo
        thumbnail = other.thumbnail
        volume = other.volume
        language = other.language
        contentAccess = other.contentAccess
        note = other.note
        stats = other.stats
        hasMusic = other.hasMusic
    }

    class Thumbnail(val url: String, val aspectRatio: Double = 1.0) : Serializable
    data class Stats(val views: Long? = null, val likes: Long? = null) : Serializable

    @OptIn(kotlin.time.ExperimentalTime::class)
    sealed interface ContentAccess {
        data object Open : ContentAccess
        data object Unlocked : ContentAccess
        data object Locked : ContentAccess
        data class Scheduled(val unlockAt: kotlin.time.Instant) : ContentAccess
    }

    companion object {
        fun create(): SChapter = SChapterImpl()
    }
}

class SChapterImpl : SChapter {
    override lateinit var url: String
    override lateinit var name: String
    override var date_upload: Long = 0

    // As in Mihon: "nan" is "not given"; a letter is a tenth ("12a" = 12.1).
    override var chapter_number: Float
        get() {
            val text = number?.ifEmpty { null } ?: return -1f
            val letter = text.last().takeIf { it.isLetter() }
            val value = text.removeSuffix(letter?.toString().orEmpty()).toFloatOrNull() ?: return -1f
            val tenths = letter?.let { it - 'a' + 1 }
            return if (tenths != null && tenths < 10 && '.' !in text) value + tenths / 10f else value
        }
        set(value) {
            val known = value.isFinite() && (value > -1f || value == -2f)
            number = if (known) {
                value.toBigDecimal().setScale(3, java.math.RoundingMode.HALF_EVEN).stripTrailingZeros().toPlainString()
            } else {
                "nan"
            }
        }
    override var scanlator: String?
        get() = scanlators.joinToString().ifEmpty { null }
        set(value) {
            scanlators = listOfNotNull(value?.trim()?.ifEmpty { null })
        }
    override var memo: JsonObject = JsonObject(emptyMap())
    override var thumbnail: SChapter.Thumbnail? = null
    override var volume: String? = "nan"
    override var number: String? = "nan"
    override var scanlators: List<String> = emptyList()
    override var language: String? = null
    override var contentAccess: SChapter.ContentAccess = SChapter.ContentAccess.Open
    override var note: String? = null
    override var stats: SChapter.Stats = SChapter.Stats()
    override var hasMusic: Boolean = false
}

open class Page(
    val url: String = "",
    var imageUrl: String? = null,
    /** extensions-lib 1.7 (Lumina doesn't play chapter music). */
    var musicKey: String? = null,
) : ProgressListener {
    open var index: Int = 0
        protected set

    @Transient
    var uri: Uri? = null

    constructor(index: Int, url: String, imageUrl: String?, musicKey: String?) : this(url, imageUrl, musicKey) {
        this.index = index
    }

    /** Up to extensions-lib 1.6. */
    constructor(
        index: Int,
        url: String = "",
        imageUrl: String? = null,
        uri: Uri? = null,
    ) : this(url, imageUrl) {
        this.index = index
        this.uri = uri
    }

    val number: Int
        get() = index + 1

    @Transient
    @Volatile
    var status: State = State.Queue

    @Transient
    @Volatile
    var progress: Int = 0

    override fun update(bytesRead: Long, contentLength: Long, done: Boolean) {
        progress = if (contentLength > 0) (100 * bytesRead / contentLength).toInt() else -1
    }

    sealed interface State {
        data object Queue : State
        data object LoadPage : State
        data object DownloadImage : State
        data object Ready : State
        data class Error(val error: Throwable) : State
    }
}
