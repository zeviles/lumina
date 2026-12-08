package android.webkit

/** Lumina: callbacks a WebView backend outside this module raises (it can't see the Android stub classes). */
object WebViewEvents {
    @JvmStatic
    fun progress(view: WebView, percent: Int) {
        runCatching { view.webChromeClient?.onProgressChanged(view, percent) }
    }

    @JvmStatic
    @Suppress("DEPRECATION")
    fun error(view: WebView, request: WebResourceRequest, code: Int, description: String) {
        val client = view.webViewClient
        runCatching { client.onReceivedError(view, code, description, request.url.toString()) }
        runCatching {
            client.onReceivedError(
                view,
                request,
                object : WebResourceError() {
                    override fun getErrorCode() = code
                    override fun getDescription(): CharSequence = description
                },
            )
        }
    }

    @JvmStatic
    fun started(view: WebView, url: String) {
        view.webViewClient.onPageStarted(view, url, null)
    }
}
