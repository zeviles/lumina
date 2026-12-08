package android.webkit

import android.content.Context
import xyz.nulldev.androidcompat.androidimpl.webview.FakeWebViewFactoryProvider

/**
 * Where WebViews come from. Lumina's bridge sets [factory] to a WebView backed by a hidden window of
 * the app's own browser engine; without it, the Playwright-based one is used (when enabled).
 */
object WebViewBackend {
    @Volatile
    @JvmStatic
    var factory: ((WebView) -> WebViewFactoryProvider)? = null

    fun create(view: WebView): WebViewFactoryProvider = factory?.invoke(view) ?: FakeWebViewFactoryProvider(view)
}

// Lumina: a View like Android's WebView, so extension code that hands it to View APIs passes the JVM verifier
// (View is made constructible at bridge start, see anitester.bridge.AndroidStubs).
@Suppress("EmptyFunctionBlock", "UnusedPrivateProperty", "TooManyFunctions")
class WebView(private val context: Context) : android.view.View(context) {
    constructor(context: Context, attrs: android.util.AttributeSet?) : this(context)
    constructor(context: Context, attrs: android.util.AttributeSet?, defStyleAttr: Int) : this(context)

    private val mProvider by lazy { WebViewBackend.create(this) }

    var webViewClient: WebViewClient
        get() = mProvider.webViewClient
        set(value) { mProvider.webViewClient = value }

    var webChromeClient: WebChromeClient? = null

    val settings: WebSettings get() = mProvider.settings

    val url: String? get() = mProvider.url
    val originalUrl: String? get() = mProvider.url
    val title: String? get() = mProvider.title
    val progress: Int get() = if (mProvider.url != null) 100 else 0

    @Suppress("UNUSED_PARAMETER")
    fun clearCache(includeDiskFiles: Boolean) {}

    fun clearFormData() {}
    fun clearHistory() {}
    fun clearSslPreferences() {}
    fun onPause() {}
    fun onResume() {}
    fun pauseTimers() {}
    fun resumeTimers() {}
    fun canGoBack() = false
    fun canGoForward() = false
    fun goBack() {}
    fun goForward() {}

    fun reload() = mProvider.reload()

    fun stopLoading() = mProvider.stopLoading()

    fun destroy() = mProvider.destroy()

    fun loadUrl(url: String, additionalHeaders: Map<String, String>) =
        mProvider.loadUrl(url, additionalHeaders)

    fun loadUrl(url: String) = mProvider.loadUrl(url)

    @Suppress("UNUSED_PARAMETER")
    fun postUrl(url: String, postData: ByteArray) = mProvider.loadUrl(url)

    fun loadData(data: String, mimeType: String?, encoding: String?) {
        mProvider.loadData(data, mimeType, encoding)
    }

    fun loadDataWithBaseURL(
        baseUrl: String?,
        data: String,
        mimeType: String?,
        encoding: String?,
        historyUrl: String?,
    ) {
        mProvider.loadDataWithBaseURL(baseUrl, data, mimeType, encoding, historyUrl)
    }

    fun addJavascriptInterface(obj: Any, name: String) {
        mProvider.addJavascriptInterface(obj, name)
    }

    fun removeJavascriptInterface(name: String) = mProvider.removeJavascriptInterface(name)

    fun evaluateJavascript(script: String, resultCallback: ValueCallback<String>?) {
        mProvider.evaluateJavascript(script, resultCallback)
    }

    /** Called back once the page has drawn; here, right away on another thread. */
    fun postVisualStateCallback(requestId: Long, callback: VisualStateCallback) {
        Thread { runCatching { callback.onComplete(requestId) } }.start()
    }

    abstract class VisualStateCallback {
        abstract fun onComplete(requestId: Long)
    }

    companion object {
        @JvmStatic
        fun getWebViewClassLoader(): ClassLoader = WebView::class.java.classLoader

        @JvmStatic
        @Suppress("UNUSED_PARAMETER")
        fun setWebContentsDebuggingEnabled(enabled: Boolean) {}

        @JvmStatic
        @Suppress("UNUSED_PARAMETER")
        fun setDataDirectorySuffix(suffix: String) {}
    }
}
