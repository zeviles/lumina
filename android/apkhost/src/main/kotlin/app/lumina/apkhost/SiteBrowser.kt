package app.lumina.apkhost

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Message
import android.text.InputType
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import android.window.OnBackInvokedDispatcher

/**
 * Lumina's own browser on Android: a source's site (or any address) as a full screen inside the app, with an
 * address bar. Cookies are shared with the extensions (AndroidCookieJar uses the same CookieManager), so a check or a
 * login done here counts for the source. Keep its rules the same as electron/siteBrowser.ts: web addresses only, no
 * pop-up windows, no downloads, no permissions, no file access.
 */
object SiteBrowser {
    /** The site on screen ("" when closed): CfSolver leaves it alone meanwhile. */
    @Volatile var host = ""
        private set

    private val ADDRESS = Regex("^((\\d{1,3}\\.){3}\\d{1,3}|[^\\s/?#:@]+\\.[^\\s/?#:@.\\d][^\\s/?#:@.]+)(:\\d+)?([/?#]\\S*)?$", RegexOption.IGNORE_CASE)
    private fun isWeb(u: String?) = u != null && (u.startsWith("https://", true) || u.startsWith("http://", true))
    private fun hostOf(u: String?) = runCatching { Uri.parse(u ?: "").host }.getOrNull() ?: ""
    private fun siteOf(u: String?) = hostOf(u).split('.').takeLast(2).joinToString(".")

    /** What was typed: an address, or words to search for (as toAddress in src/lib/siteBrowser.ts). */
    private fun toAddress(text: String): String {
        val t = text.trim()
        if (isWeb(t)) return t
        if (ADDRESS.matches(t)) return "https://$t"
        return "https://duckduckgo.com/?q=" + Uri.encode(t)
    }

    /** Opens [url] over [act]; [onClose] runs on the main thread once it's closed. Call on the main thread. */
    @SuppressLint("SetJavaScriptEnabled")
    fun open(act: Activity, url: String, onClose: () -> Unit) {
        val dp = { v: Int -> TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), act.resources.displayMetrics).toInt() }
        val note = { s: String -> Toast.makeText(act, s, Toast.LENGTH_SHORT).show() }
        val wv = WebView(act)
        val dialog = Dialog(act, android.R.style.Theme_DeviceDefault_NoActionBar)

        fun button(label: String, what: String, click: () -> Unit) = TextView(act).apply {
            text = label
            contentDescription = what
            textSize = 22f
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            isFocusable = true
            isClickable = true
            val out = TypedValue()
            if (act.theme.resolveAttribute(android.R.attr.selectableItemBackgroundBorderless, out, true)) setBackgroundResource(out.resourceId)
            setOnClickListener { click() }
        }
        val address = EditText(act).apply {
            setSingleLine()
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            imeOptions = EditorInfo.IME_ACTION_GO
            setSelectAllOnFocus(true)
            setTextColor(Color.WHITE)
            setHintTextColor(Color.GRAY)
            hint = "Type an address or search"
            textSize = 14f
            setPadding(dp(14), dp(8), dp(14), dp(8))
            background = GradientDrawable().apply {
                cornerRadius = dp(18).toFloat()
                setColor(Color.rgb(34, 30, 48))
            }
            setText(url)
        }
        val back = button("\u2039", "Back") { if (wv.canGoBack()) wv.goBack() }
        val forward = button("\u203A", "Forward") { if (wv.canGoForward()) wv.goForward() }
        val reload = button("\u21BB", "Reload") { wv.reload() }
        val close = button("\u2715", "Close the browser") { dialog.dismiss() }
        val bar = LinearLayout(act).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(4), dp(6), dp(4), dp(6))
            for (b in listOf(close, back, forward)) addView(b, LinearLayout.LayoutParams(dp(42), dp(42)))
            addView(address, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            addView(reload, LinearLayout.LayoutParams(dp(46), dp(42)))
        }
        val progress = ProgressBar(act, null, android.R.attr.progressBarStyleHorizontal).apply { max = 100 }
        val root = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(9, 8, 15))
            addView(bar)
            addView(progress, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(3)))
            addView(wv, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
            // Stay clear of the status bar, the navigation bar and the keyboard.
            setOnApplyWindowInsetsListener { v, i ->
                if (Build.VERSION.SDK_INT >= 30) {
                    val s = i.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                    v.setPadding(s.left, s.top, s.right, s.bottom)
                    WindowInsets.CONSUMED
                } else {
                    @Suppress("DEPRECATION")
                    v.setPadding(i.systemWindowInsetLeft, i.systemWindowInsetTop, i.systemWindowInsetRight, i.systemWindowInsetBottom)
                    @Suppress("DEPRECATION")
                    i.consumeSystemWindowInsets()
                }
            }
        }

        fun update(u: String?) {
            if (!address.hasFocus() && isWeb(u)) address.setText(u)
            back.alpha = if (wv.canGoBack()) 1f else 0.35f
            forward.alpha = if (wv.canGoForward()) 1f else 0.35f
        }
        fun go(to: String) {
            (act.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager)?.hideSoftInputFromWindow(address.windowToken, 0)
            wv.requestFocus()
            wv.loadUrl(to)
        }
        address.setOnEditorActionListener { _, _, e ->
            if (e != null && e.action != KeyEvent.ACTION_DOWN) return@setOnEditorActionListener true
            if (address.text.isNotBlank()) go(toAddress(address.text.toString()))
            true
        }

        with(wv.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            builtInZoomControls = true
            displayZoomControls = false
            useWideViewPort = true
            loadWithOverviewMode = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            // With this on, a pop-up asks onCreateWindow instead of replacing the page.
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = false
        }
        // The default User-Agent on purpose: a pass only works with the one it was earned with, and extensions use it too.
        CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true)
        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = !isWeb(request.url.toString())

            override fun onPageStarted(view: WebView, u: String?, icon: Bitmap?) {
                host = hostOf(u)
                update(u)
            }

            override fun onPageFinished(view: WebView, u: String?) = update(u)

            override fun doUpdateVisitedHistory(view: WebView, u: String?, isReload: Boolean) = update(u)

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) note("This page couldn't be opened (${error.description})")
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                note("This page stopped working")
                dialog.dismiss()
                return true
            }
        }
        wv.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView, p: Int) {
                progress.progress = p
                progress.visibility = if (p in 1..99) View.VISIBLE else View.INVISIBLE
            }

            override fun onCreateWindow(view: WebView, isDialog: Boolean, userGesture: Boolean, result: Message): Boolean {
                // A tapped link of the same site opens here; other pop-ups (mostly ads) stay shut.
                val hit = view.hitTestResult
                val link = if (userGesture && hit.type == WebView.HitTestResult.SRC_ANCHOR_TYPE) hit.extra else null
                if (link != null && isWeb(link) && siteOf(link) == siteOf(view.url)) view.post { view.loadUrl(link) } else note("Pop-up stopped")
                return false
            }
        }
        wv.setDownloadListener { _, _, _, _, _ -> note("Lumina doesn't download files from websites") }

        val goBack = { if (wv.canGoBack()) wv.goBack() else dialog.dismiss() }
        dialog.setContentView(root)
        dialog.setOnKeyListener { _, code, e ->
            if (code != KeyEvent.KEYCODE_BACK) return@setOnKeyListener false
            if (e.action == KeyEvent.ACTION_UP && !e.isCanceled) goBack()
            true
        }
        // Newer Androids send the back gesture here instead of as a key.
        if (Build.VERSION.SDK_INT >= 33) dialog.onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { goBack() }
        dialog.setOnDismissListener {
            host = ""
            CookieManager.getInstance().flush()
            CfSolver.visited(url)
            wv.url?.let(CfSolver::visited)
            wv.stopLoading()
            root.removeView(wv)
            wv.destroy()
            onClose()
        }
        dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE or WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN)
        dialog.show()
        dialog.window?.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        host = hostOf(url)
        wv.requestFocus()
        wv.loadUrl(url)
    }
}
