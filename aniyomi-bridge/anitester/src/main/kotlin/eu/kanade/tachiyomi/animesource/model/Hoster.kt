package eu.kanade.tachiyomi.animesource.model

/*
 * Aniyomi extension-lib 16 hoster model (Lumina). An episode has hosters (servers); each hoster
 * resolves to videos, either listed up front (videoList) or loaded later with getVideoList(hoster).
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
open class Hoster(
    val hosterUrl: String = "",
    val hosterName: String = "",
    val videoList: List<Video>? = null,
    val internalData: String = "",
    val lazy: Boolean = false,
) {
    @Transient
    @Volatile
    var status: State = State.IDLE

    enum class State { IDLE, LOADING, READY, ERROR }

    companion object {
        const val NO_HOSTER_LIST = "no_hoster_list"

        fun List<Video>.toHosterList(): List<Hoster> =
            listOf(Hoster(hosterUrl = "", hosterName = NO_HOSTER_LIST, videoList = this))
    }
}
