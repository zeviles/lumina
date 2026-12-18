package eu.kanade.tachiyomi.network.interceptor

import android.content.Context
import app.lumina.apkhost.CfSolver
import eu.kanade.tachiyomi.network.AndroidCookieJar
import okhttp3.Interceptor
import okhttp3.Response
import java.io.IOException

/**
 * Cloudflare's browser check, as in Mihon: the page is loaded in a hidden WebView with the request's User-Agent
 * until the check sets a fresh cf_clearance cookie, then the request is made again. A check that wants a click
 * shows inside Lumina (CfSolver). The cookie store is shared (AndroidCookieJar).
 */
class CloudflareInterceptor(
    private val context: Context,
    private val cookieJar: AndroidCookieJar,
    private val defaultUserAgentProvider: () -> String,
) : Interceptor {

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val response = chain.proceed(request)
        if (response.code !in ERROR_CODES || response.header("Server")?.contains("cloudflare", true) != true) return response
        val body = runCatching { response.peekBody(96 * 1024).string() }.getOrDefault("")
        if (!CfSolver.isChallenge(response.code, response.header("cf-mitigated"), response.header("Server"), body)) {
            if (CfSolver.isBlockPage(body)) {
                response.close()
                throw IOException("${request.url.host} is blocking this connection (Cloudflare \"you have been blocked\", not a check you can pass). Try again later, use a VPN, or pick another source.")
            }
            return response
        }
        response.close()
        val url = request.url.toString()
        val old = CfSolver.clearance(url)
        val headers = request.headers.toMultimap().mapValues { it.value.joinToString(",") }
        val ua = request.header("User-Agent") ?: defaultUserAgentProvider()
        if (!CfSolver.solve(context, url, ua, headers, old)) {
            if (CfSolver.refused(url)) throw IOException("${request.url.host} is blocking Lumina: its Cloudflare check passed, then turned its own pass away. Ticking again won't help. Pick another source.")
            if (CfSolver.wantsTap(url)) throw IOException("${request.url.host} needs a quick check first.")
            throw IOException("${request.url.host}'s Cloudflare check wasn't passed. Try again, and tick the box if it asks.")
        }
        return chain.proceed(request)
    }

    companion object {
        private val ERROR_CODES = listOf(403, 503, 429)
    }
}
