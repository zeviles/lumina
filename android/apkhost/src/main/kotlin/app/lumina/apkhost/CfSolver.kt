package app.lumina.apkhost

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.content.Context
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import java.lang.ref.WeakReference
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Cloudflare checks on Android, for APK extensions (OkHttp) and JS extensions alike. Like Mihon: the site is
 * loaded in a hidden WebView with the same User-Agent, and most checks pass there by themselves in a few
 * seconds, with nothing shown. A check that wants a click ("Verify you are human") then opens inside Lumina,
 * over the app, with a Cancel button; it closes by itself once passed. Never another app or browser.
 *
 * One check per site at a time: requests that hit the same check wait for it and reuse its pass.
 */
object CfSolver {
    /** The activity on screen (set by Lumina's plugin): checks that want a click show over it. */
    @Volatile var activity: WeakReference<Activity>? = null

    /** A video or chapter is open (still reported, no longer used: see mayShow). */
    @Volatile var watching = false
    @Volatile var allowUntil = 0L
    /**
     * Only right after Retry on a source. While watching, leftovers from the automatic source search put the check in
     * front of the episode, and ticking it rarely got through: such a site is skipped and another source plays.
     */
    private fun mayShow(host: String) = System.currentTimeMillis() < allowUntil && (allowHost.isEmpty() || siteOf(allowHost) == siteOf(host))
    /** The site Retry was pressed for ("" when not known: then any). */
    @Volatile private var allowHost = ""
    private fun siteOf(host: String) = host.split('.').takeLast(2).joinToString(".")
    fun allow(host: String?) {
        allowHost = host ?: ""
        refusedAt.clear()
        allowUntil = System.currentTimeMillis() + 60_000L
    }
    /** Sites that gave a pass and then turned that same pass away, twice (see cfRefusedAt in electron/main.ts). */
    private val refusedAt = ConcurrentHashMap<String, Long>()
    private const val REFUSED_MS = 1_800_000L
    fun refused(url: String): Boolean {
        val host = runCatching { java.net.URI(url).host }.getOrNull() ?: return false
        return System.currentTimeMillis() - (refusedAt[host] ?: return false) < REFUSED_MS
    }
    /** Hosts whose check wants a tap, found while nothing was being watched: skipped at once for a while. */
    private val wantsTap = ConcurrentHashMap<String, Long>()
    private const val LATER_MS = 600_000L
    fun wantsTap(url: String): Boolean {
        val host = runCatching { java.net.URI(url).host }.getOrNull() ?: return false
        return System.currentTimeMillis() - (wantsTap[host] ?: return false) < LATER_MS
    }

    /** Seen in Lumina's browser: earlier notes about this site no longer hold. */
    fun visited(url: String) {
        val host = runCatching { java.net.URI(url).host }.getOrNull() ?: return
        refusedAt.remove(host)
        wantsTap.remove(host)
    }

    private val main = Handler(Looper.getMainLooper())
    private val locks = ConcurrentHashMap<String, Any>()
    private const val QUIET_MS = 7_000L
    /** With nothing to show, a check that passes by itself gets longer (about 15 s when measured). */
    private const val HIDDEN_MS = 18_000L
    private const val CLICK_MS = 150_000L
    private val ON_CHECK = Regex("just a moment|attention required|un instant|einen moment|un momento|checking your browser|security verification", RegexOption.IGNORE_CASE)

    fun clearance(url: String): String? =
        CookieManager.getInstance().getCookie(url)?.split(';')?.map { it.trim() }?.firstOrNull { it.startsWith("cf_clearance=") }?.substringAfter('=')

    /** Is this (status, headers, start of body) Cloudflare's check, as opposed to the site's answer or a block page? */
    fun isChallenge(code: Int, mitigated: String?, server: String?, body: String): Boolean {
        if (code != 403 && code != 503 && code != 429) return false
        if (mitigated.equals("challenge", true)) return true
        if (server?.contains("cloudflare", true) != true) return false
        return body.contains("challenge-platform") || body.contains("cf-chl") || ON_CHECK.containsMatchIn(body.take(4000))
    }

    /** "Sorry, you have been blocked": a firewall rule, not a check anyone can pass. */
    fun isBlockPage(body: String) = Regex("you have been blocked|cf-error-details|error code:?\\s*10(0[0-9]|1[0-9]|20)\\b", RegexOption.IGNORE_CASE).containsMatchIn(body)

    /**
     * Passes the check for [url] with [userAgent]. Blocks the calling thread (never call it on the main thread).
     * [old] is the pass that just failed, if any: a different one means another request already got a fresh one.
     * Returns true once the site has a fresh pass.
     */
    fun solve(context: Context, url: String, userAgent: String, headers: Map<String, String> = emptyMap(), old: String? = null): Boolean {
        val host = runCatching { java.net.URI(url).host }.getOrNull() ?: return false
        synchronized(locks.getOrPut(host) { Any() }) {
            val now = clearance(url)
            if (now != null && now != old) return true
            // Open in Lumina's browser right now: a second check would throw away the pass being earned there.
            if (SiteBrowser.host == host) return false
            if (refused(url)) return false
            if (wantsTap(url) && !mayShow(host)) return false
            // The pass that just failed: drop it, so only a fresh one counts.
            if (now != null) forget(host)
            return run(context, url, host, userAgent, headers)
        }
    }

    private fun forget(host: String) {
        val cm = CookieManager.getInstance()
        val labels = host.split('.')
        for (i in 0 until labels.size - 1) {
            val d = labels.drop(i).joinToString(".")
            cm.setCookie("https://$d/", "cf_clearance=; Max-Age=0; Path=/; Domain=.$d")
            cm.setCookie("https://$d/", "cf_clearance=; Max-Age=0; Path=/")
        }
        cm.flush()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun run(context: Context, url: String, host: String, userAgent: String, headers: Map<String, String>): Boolean {
        val done = CountDownLatch(1)
        var passed = false
        var webView: WebView? = null
        var dialog: Dialog? = null
        val started = System.currentTimeMillis()
        var calm = 0
        val seen = HashSet<String>()
        var refusals = 0
        val quietMs = if (mayShow(host)) QUIET_MS else HIDDEN_MS
        main.post {
            // An activity's context, when there is one, so the same page can be shown if it wants a click.
            val act = activity?.get()?.takeIf { !it.isFinishing && !it.isDestroyed }
            val wv = WebView(act ?: context)
            webView = wv
            with(wv.settings) {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                userAgentString = userAgent
            }
            CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true)
            clearance(url)?.let { seen.add(it) }
            wv.webViewClient = object : WebViewClient() {
                // Android closes the whole app when nobody says this is dealt with.
                override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
                    done.countDown()
                    return true
                }

                override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                    if (!request.isForMainFrame || (response.statusCode != 403 && response.statusCode != 503)) return
                    // Challenged again although the site just gave a pass.
                    val pass = clearance(url) ?: return
                    if (seen.add(pass) && ++refusals >= 2) {
                        refusedAt[host] = System.currentTimeMillis()
                        done.countDown()
                    }
                }
            }
            wv.loadUrl(url, headers.filterKeys { !it.equals("Cookie", true) && !it.equals("User-Agent", true) })
            val poll = object : Runnable {
                override fun run() {
                    if (done.count == 0L) return
                    val title = wv.title ?: ""
                    if (clearance(url) != null && !ON_CHECK.containsMatchIn(title)) {
                        passed = true
                        CookieManager.getInstance().flush()
                        done.countDown()
                        return
                    }
                    val waited = System.currentTimeMillis() - started
                    // The WebView was let straight through (only the extension's client was stopped): nothing to
                    // wait for; its cookies are what the requests need.
                    calm = if (wv.progress >= 100 && title.isNotEmpty() && !ON_CHECK.containsMatchIn(title)) calm + 1 else 0
                    if (calm >= 4 && waited > 2500) {
                        passed = true
                        CookieManager.getInstance().flush()
                        done.countDown()
                        return
                    }
                    // Still on the check after a few seconds: it wants you. Show it inside Lumina.
                    if (dialog == null && waited > quietMs) {
                        // Searches and lists never put a check in front of you.
                        wantsTap[host] = System.currentTimeMillis()
                        if (!mayShow(host)) {
                            done.countDown()
                            return
                        }
                        val a = activity?.get()?.takeIf { !it.isFinishing && !it.isDestroyed }
                        if (a == null || wv.context !is Activity) {
                            done.countDown()
                            return
                        }
                        dialog = showDialog(a, wv, host) { done.countDown() }
                    }
                    main.postDelayed(this, 400)
                }
            }
            main.postDelayed(poll, 800)
        }
        done.await(quietMs + CLICK_MS, TimeUnit.MILLISECONDS)
        done.countDown()
        if (passed) wantsTap.remove(host)
        main.post {
            runCatching { dialog?.setOnDismissListener(null); dialog?.dismiss() }
            webView?.run {
                stopLoading()
                (parent as? ViewGroup)?.removeView(this)
                destroy()
            }
        }
        return passed
    }

    private fun showDialog(act: Activity, wv: WebView, host: String, onCancel: () -> Unit): Dialog {
        val dp = { v: Int -> TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), act.resources.displayMetrics).toInt() }
        val root = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(9, 8, 15))
        }
        val bar = LinearLayout(act).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(16), dp(10), dp(8), dp(10))
        }
        val label = TextView(act).apply {
            text = "$host wants a quick check. Tap the box if it asks; this closes by itself."
            setTextColor(Color.WHITE)
            textSize = 14f
        }
        val cancel = Button(act).apply { text = "Cancel" }
        bar.addView(label, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        bar.addView(cancel)
        root.addView(bar)
        (wv.parent as? ViewGroup)?.removeView(wv)
        root.addView(wv, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        val d = Dialog(act, android.R.style.Theme_DeviceDefault_NoActionBar)
        d.setContentView(root)
        d.setOnDismissListener { onCancel() }
        cancel.setOnClickListener { d.dismiss() }
        d.show()
        return d
    }
}
