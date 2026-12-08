package eu.kanade.tachiyomi.animesource.model

/** Chapter markers inside a video (opening, ending…). */
enum class ChapterType {
    Opening,
    Ending,
    Recap,
    MixedOp,
    Other,
}

data class TimeStamp(
    val start: Double,
    val end: Double,
    val name: String,
    val type: ChapterType = ChapterType.Other,
)
