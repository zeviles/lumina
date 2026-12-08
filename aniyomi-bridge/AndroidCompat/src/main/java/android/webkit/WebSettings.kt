/*
 * Copyright (C) 2007 The Android Open Source Project
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

package android.webkit

import android.content.Context
import playwright.utils.PlaywrightStatics

@Suppress("UnnecessaryAbstractClass")
abstract class WebSettings {
    abstract var loadWithOverviewMode: Boolean

    abstract var useWideViewPort: Boolean

    abstract var blockNetworkLoads: Boolean

    abstract var javaScriptEnabled: Boolean

    abstract var databaseEnabled: Boolean

    abstract var domStorageEnabled: Boolean

    abstract var userAgentString: String?

    abstract var cacheMode: Int

    // Lumina: settings extensions set in passing; kept so they can be read back.
    open var blockNetworkImage: Boolean = false
    open var loadsImagesAutomatically: Boolean = true
    open var mixedContentMode: Int = MIXED_CONTENT_NEVER_ALLOW
    open var allowFileAccess: Boolean = false
    open var allowContentAccess: Boolean = true
    open var allowFileAccessFromFileURLs: Boolean = false
    open var allowUniversalAccessFromFileURLs: Boolean = false
    open var javaScriptCanOpenWindowsAutomatically: Boolean = false
    open var mediaPlaybackRequiresUserGesture: Boolean = true
    open var builtInZoomControls: Boolean = false
    open var displayZoomControls: Boolean = true
    open var textZoom: Int = 100
    open var defaultTextEncodingName: String = "UTF-8"
    open var offscreenPreRaster: Boolean = false
    open var safeBrowsingEnabled: Boolean = true
    private var multipleWindows = false
    private var zoom = true

    fun setSupportMultipleWindows(support: Boolean) { multipleWindows = support }
    fun supportMultipleWindows() = multipleWindows
    fun setSupportZoom(support: Boolean) { zoom = support }
    fun supportZoom() = zoom
    @Suppress("UNUSED_PARAMETER") fun setGeolocationEnabled(flag: Boolean) {}
    @Suppress("UNUSED_PARAMETER") fun setAppCacheEnabled(flag: Boolean) {}
    @Suppress("UNUSED_PARAMETER") fun setRenderPriority(priority: Any?) {}

    companion object {
        @JvmStatic
        @Suppress("UNUSED_PARAMETER")
        fun getDefaultUserAgent(context: Context) = PlaywrightStatics.userAgent

        const val LOAD_DEFAULT = -1

        @Deprecated("Obsolete, use LOAD_DEFAULT instead.")
        const val LOAD_NORMAL = 0
        const val LOAD_CACHE_ELSE_NETWORK = 1
        const val LOAD_NO_CACHE = 2
        const val LOAD_CACHE_ONLY = 3

        const val MIXED_CONTENT_ALWAYS_ALLOW = 0
        const val MIXED_CONTENT_NEVER_ALLOW = 1
        const val MIXED_CONTENT_COMPATIBILITY_MODE = 2
    }
}
