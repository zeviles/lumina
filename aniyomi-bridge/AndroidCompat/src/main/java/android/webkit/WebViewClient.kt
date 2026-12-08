/*
 * Copyright (C) 2008 The Android Open Source Project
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


import android.graphics.Bitmap
import android.net.http.SslError

@Suppress("UNUSED_PARAMETER", "TooManyFunctions")
open class WebViewClient {
    // Lumina: Android's signature (with the favicon). The backend calls this one; it forwards to the short form.
    open fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) = onPageStarted(view, url)

    open fun onPageStarted(view: WebView, url: String) {}

    open fun onPageFinished(view: WebView, url: String) {}

    open fun onPageCommitVisible(view: WebView, url: String) {}

    open fun onLoadResource(view: WebView, url: String) {}

    @Deprecated("Use shouldInterceptRequest(WebView, WebResourceRequest) instead.")
    open fun shouldInterceptRequest(view: WebView, url: String): WebResourceResponse? = null

    open fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? = null

    @Deprecated("Use shouldOverrideUrlLoading(WebView, WebResourceRequest) instead")
    open fun shouldOverrideUrlLoading(view: WebView, url: String) = false

    open fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = false

    @Deprecated("Use onReceivedError(WebView, WebResourceRequest, WebResourceError) instead")
    open fun onReceivedError(view: WebView, errorCode: Int, description: String?, failingUrl: String?) {}

    open fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {}

    open fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {}

    open fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {}

    open fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {}

    companion object {
        const val ERROR_UNKNOWN = -1
        const val ERROR_HOST_LOOKUP = -2
        const val ERROR_CONNECT = -6
        const val ERROR_TIMEOUT = -8
    }
}
