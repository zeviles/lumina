package eu.kanade.tachiyomi.network.interceptor

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.webkit.WebView
import android.webkit.WebViewClient
import eu.kanade.tachiyomi.network.AndroidCookieJar
import okhttp3.Interceptor
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Cloudflare's browser check: load the page in a hidden WebView (same User-Agent) until the check
 * sets a fresh cf_clearance cookie, then retry the request. The cookie store is shared (AndroidCookieJar).
 */
class CloudflareInterceptor(
    private val context: Context,
    private val cookieJar: AndroidCookieJar,
    private val defaultUserAgentProvider: () -> String,
) : Interceptor {

    private val handler = Handler(Looper.getMainLooper())

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val response = chain.proceed(request)
        if (response.code !in ERROR_CODES || response.header("Server") !in SERVER_CHECK) return response
        response.close()
        val old = cookieJar.get(request.url).firstOrNull { it.name == "cf_clearance" }?.value
        cookieJar.remove(request.url, COOKIE_NAMES, 0)
        if (!solve(request, old)) throw IOException("Cloudflare's check didn't pass. Open the site in a browser once, then try again.")
        return chain.proceed(request)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun solve(request: Request, old: String?): Boolean {
        val done = CountDownLatch(1)
        var webView: WebView? = null
        val origin = request.url.toString()
        val headers = request.headers.toMultimap().mapValues { it.value.joinToString(",") }.filterKeys { !it.equals("Cookie", true) }
        handler.post {
            val wv = WebView(context)
            webView = wv
            with(wv.settings) {
                javaScriptEnabled = true
                domStorageEnabled = true
                userAgentString = request.header("User-Agent") ?: defaultUserAgentProvider()
            }
            wv.webViewClient = WebViewClient()
            wv.loadUrl(origin, headers)
            val poll = object : Runnable {
                override fun run() {
                    val now = cookieJar.get(request.url).firstOrNull { it.name == "cf_clearance" }?.value
                    if (now != null && now != old) done.countDown() else if (done.count > 0) handler.postDelayed(this, 500)
                }
            }
            handler.postDelayed(poll, 1000)
        }
        val ok = done.await(30, TimeUnit.SECONDS)
        done.countDown()
        handler.post {
            webView?.run {
                stopLoading()
                destroy()
            }
        }
        return ok
    }

    companion object {
        private val ERROR_CODES = listOf(403, 503)
        private val SERVER_CHECK = arrayOf("cloudflare-nginx", "cloudflare")
        private val COOKIE_NAMES = listOf("cf_clearance")
    }
}
