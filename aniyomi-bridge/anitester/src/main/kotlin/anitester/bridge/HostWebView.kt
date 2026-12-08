package anitester.bridge

/*
 * Lumina: android.webkit.WebView backed by a hidden window of the app's own browser engine (Electron).
 *
 * Extensions use a WebView to run a site's JavaScript: to read a video link a player script builds, to
 * catch a request the page makes (shouldInterceptRequest), or to call back through a JavaScript
 * interface. Here each WebView is a hidden Lumina window:
 *   bridge → Lumina (Host.ask):   wv.open, wv.load, wv.loadData, wv.iface, wv.eval, wv.destroy
 *   Lumina → bridge (stdin):      {"wv":id,"ev":"started"|"finished"|"error"|"request"|"js", "n":k, …}
 *   bridge → Lumina (stdout):     {"wvr":k,"result":{…}}  for "request" and "js", which wait for an answer.
 * Cookies go both ways: the bridge's cookies for a page go with wv.load, the window's come back on "finished".
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import android.net.Uri
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.WebViewFactoryProvider
import io.github.oshai.kotlinlogging.KotlinLogging
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import xyz.nulldev.androidcompat.androidimpl.webview.FakeWebViewSettings
import java.lang.reflect.Method
import java.lang.reflect.Modifier
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

private val logger = KotlinLogging.logger {}

class HostWebView(private val view: WebView) : WebViewFactoryProvider {
    private val id = seq.getAndIncrement()

    @Volatile private var opened = false

    @Volatile private var current: String? = null

    @Volatile private var pageTitle: String? = null

    private val interfaces = ConcurrentHashMap<String, Any>()

    override var webViewClient = WebViewClient()

    override val settings by lazy { FakeWebViewSettings() }

    override val browser get() = throw UnsupportedOperationException("Not a Playwright WebView")

    override val page get() = throw UnsupportedOperationException("Not a Playwright WebView")

    override val url get() = current

    override val title get() = pageTitle

    private fun ensureOpen() {
        if (opened) return
        synchronized(this) {
            if (opened) return
            views[id] = this
            logger.info { "WebView $id opening" }
            Host.ask(
                "wv.open",
                buildJsonObject {
                    put("id", id)
                    put("ua", settings.userAgentString ?: "")
                    put("js", settings.javaScriptEnabled)
                },
                30_000,
            )
            opened = true
        }
    }

    /** Which hooks the extension's client overrides, so Lumina only asks about requests when it must. */
    private fun hooks() = buildJsonObject {
        val c = webViewClient.javaClass
        fun overrides(name: String) = c != WebViewClient::class.java &&
            generateSequence<Class<*>>(c) { it.superclass }.takeWhile { it != WebViewClient::class.java }
                .any { k -> k.declaredMethods.any { it.name == name } }
        put("intercept", overrides("shouldInterceptRequest") || overrides("shouldOverrideUrlLoading") || overrides("onLoadResource"))
        put("noImages", settings.blockNetworkImage || !settings.loadsImagesAutomatically)
        put("ua", settings.userAgentString ?: "")
    }

    override fun loadUrl(url: String, additionalHeaders: Map<String, String>) {
        ensureOpen()
        current = url
        logger.info { "WebView $id loading $url" }
        val cookies = runCatching { CookieManager.getInstance().getCookie(url) }.getOrNull().orEmpty()
        Host.ask(
            "wv.load",
            buildJsonObject {
                put("id", id)
                put("url", url)
                put("cookies", cookies)
                putJsonObject("headers") { additionalHeaders.forEach { (k, v) -> put(k, v) } }
                put("hooks", hooks())
            },
            30_000,
        )
    }

    override fun loadUrl(url: String) = loadUrl(url, emptyMap())

    override fun loadData(data: String, mimeType: String?, encoding: String?) =
        loadDataWithBaseURL(null, data, mimeType, encoding, null)

    override fun loadDataWithBaseURL(baseUrl: String?, data: String, mimeType: String?, encoding: String?, historyUrl: String?) {
        ensureOpen()
        current = baseUrl ?: "about:blank"
        val cookies = baseUrl?.let { runCatching { CookieManager.getInstance().getCookie(it) }.getOrNull() }.orEmpty()
        Host.ask(
            "wv.loadData",
            buildJsonObject {
                put("id", id)
                put("html", data)
                put("mime", mimeType ?: "text/html")
                put("baseUrl", baseUrl ?: "")
                put("cookies", cookies)
                put("hooks", hooks())
            },
            30_000,
        )
    }

    override fun addJavascriptInterface(obj: Any, name: String) {
        interfaces[name] = obj
        ensureOpen()
        Host.ask(
            "wv.iface",
            buildJsonObject {
                put("id", id)
                put("name", name)
                put("methods", buildJsonArray { methodsOf(obj).map { it.name }.distinct().forEach { add(JsonPrimitive(it)) } })
            },
            30_000,
        )
    }

    override fun removeJavascriptInterface(name: String) {
        interfaces.remove(name)
    }

    override fun evaluateJavascript(script: String, resultCallback: ValueCallback<String>?) {
        ensureOpen()
        Thread {
            val value = runCatching {
                val r = Host.ask(
                    "wv.eval",
                    buildJsonObject {
                        put("id", id)
                        put("script", script)
                    },
                    60_000,
                )
                (r as? JsonPrimitive)?.contentOrNull ?: r.toString()
            }.getOrElse {
                logger.debug { "evaluateJavascript failed: $it" }
                "null"
            }
            runCatching { resultCallback?.onReceiveValue(value) }
        }.apply { isDaemon = true }.start()
    }

    override fun reload() {
        current?.let { loadUrl(it) }
    }

    override fun stopLoading() {
        if (opened) runCatching { Host.ask("wv.stop", buildJsonObject { put("id", id) }, 10_000) }
    }

    override fun destroy() {
        if (!opened) return
        opened = false
        views.remove(id)
        runCatching { Host.ask("wv.destroy", buildJsonObject { put("id", id) }, 10_000) }
    }

    // ── Events from Lumina ──

    private fun saveCookies(list: JsonElement?) {
        val manager = runCatching { CookieManager.getInstance() }.getOrNull() ?: return
        (list as? JsonArray)?.forEach { c ->
            runCatching {
                val o = c.jsonObject
                val domain = o["domain"]!!.jsonPrimitive.content.trimStart('.')
                val name = o["name"]!!.jsonPrimitive.content
                val value = o["value"]!!.jsonPrimitive.content
                val path = o["path"]?.jsonPrimitive?.contentOrNull ?: "/"
                manager.setCookie("https://$domain", "$name=$value; Domain=$domain; Path=$path")
            }
        }
    }

    private fun request(o: JsonObject): WebResourceRequest {
        val u = o["url"]?.jsonPrimitive?.content ?: ""
        val method = o["method"]?.jsonPrimitive?.contentOrNull ?: "GET"
        val main = o["main"]?.jsonPrimitive?.booleanOrNull ?: false
        val headers = (o["headers"] as? JsonObject)?.mapValues { it.value.jsonPrimitive.content } ?: emptyMap()
        return object : WebResourceRequest {
            override fun getUrl(): Uri = Uri.parse(u)
            override fun isForMainFrame() = main
            override fun isRedirect() = false
            override fun hasGesture() = false
            override fun getMethod() = method
            override fun getRequestHeaders() = headers
        }
    }

    @Suppress("DEPRECATION")
    private fun onRequest(o: JsonObject): JsonObject {
        val req = request(o)
        val u = req.url.toString()
        runCatching { webViewClient.onLoadResource(view, u) }
        if (req.isForMainFrame && o["nav"]?.jsonPrimitive?.booleanOrNull == true) {
            val stop = runCatching { webViewClient.shouldOverrideUrlLoading(view, req) || webViewClient.shouldOverrideUrlLoading(view, u) }.getOrDefault(false)
            if (stop) return buildJsonObject { put("action", "abort") }
        }
        val res = runCatching { webViewClient.shouldInterceptRequest(view, req) ?: webViewClient.shouldInterceptRequest(view, u) }
            .onFailure { logger.debug { "shouldInterceptRequest failed: $it" } }.getOrNull()
            ?: return buildJsonObject { put("action", "continue") }
        val body = runCatching { res.data?.use { it.readBytes() } }.getOrNull() ?: ByteArray(0)
        return buildJsonObject {
            put("action", "fulfill")
            put("status", res.statusCode.takeIf { it in 100..599 } ?: 200)
            put("mime", res.mimeType ?: "application/octet-stream")
            put("encoding", res.encoding ?: "")
            putJsonObject("headers") { res.responseHeaders?.forEach { (k, v) -> if (k != null && v != null) put(k, v) } }
            put("body", Base64.getEncoder().encodeToString(body))
        }
    }

    private fun onJs(o: JsonObject): JsonObject {
        val name = o["name"]?.jsonPrimitive?.content
        val method = o["method"]?.jsonPrimitive?.content
        val args = (o["args"] as? JsonArray) ?: JsonArray(emptyList())
        val obj = interfaces[name] ?: return buildJsonObject { put("value", JsonNull) }
        val m = methodsOf(obj).firstOrNull { it.name == method && it.parameterCount == args.size }
            ?: methodsOf(obj).firstOrNull { it.name == method }
            ?: return buildJsonObject { put("value", JsonNull) }
        val params = m.parameterTypes.mapIndexed { i, t -> convert(args.getOrNull(i), t) }.toTypedArray()
        val result = runCatching {
            // Interface objects are often of a non-public class.
            m.isAccessible = true
            m.invoke(obj, *params)
        }
            .onFailure { logger.warn { "JavaScript interface $name.$method failed: ${(it as? java.lang.reflect.InvocationTargetException)?.targetException ?: it}" } }
            .getOrNull()
        return buildJsonObject {
            put(
                "value",
                when (result) {
                    null, Unit -> JsonNull
                    is Boolean -> JsonPrimitive(result)
                    is Number -> JsonPrimitive(result)
                    else -> JsonPrimitive(result.toString())
                },
            )
        }
    }

    fun event(o: JsonObject): JsonObject? {
        val ev = o["ev"]?.jsonPrimitive?.content
        val u = o["url"]?.jsonPrimitive?.contentOrNull ?: current ?: ""
        return when (ev) {
            "started" -> {
                current = u
                runCatching { android.webkit.WebViewEvents.started(view, u) }
                null
            }
            "finished" -> {
                current = u
                pageTitle = o["title"]?.jsonPrimitive?.contentOrNull
                saveCookies(o["cookies"])
                android.webkit.WebViewEvents.progress(view, 100)
                runCatching { webViewClient.onPageFinished(view, u) }
                null
            }
            "error" -> {
                val code = o["code"]?.jsonPrimitive?.intOrNull ?: WebViewClient.ERROR_UNKNOWN
                val desc = o["description"]?.jsonPrimitive?.contentOrNull ?: "error"
                android.webkit.WebViewEvents.error(view, request(o), code, desc)
                null
            }
            "request" -> onRequest(o)
            "js" -> onJs(o)
            else -> null
        }
    }

    companion object {
        private val seq = AtomicInteger(1)
        private val views = ConcurrentHashMap<Int, HostWebView>()

        /** Handles one event line from Lumina; answers it when it carries an "n". */
        fun dispatch(o: JsonObject, reply: (JsonObject) -> Unit) {
            val id = o["wv"]?.jsonPrimitive?.intOrNull ?: return
            val n = o["n"]?.jsonPrimitive?.intOrNull
            val result = runCatching { views[id]?.event(o) }.getOrNull()
            if (n != null) {
                reply(
                    buildJsonObject {
                        put("wvr", n)
                        put("result", result ?: buildJsonObject { put("action", "continue") })
                    },
                )
            }
        }

        private fun methodsOf(obj: Any): List<Method> =
            obj.javaClass.methods.filter { it.declaringClass != Any::class.java && !Modifier.isStatic(it.modifiers) }

        private fun convert(v: JsonElement?, t: Class<*>): Any? {
            val p = v as? JsonPrimitive
            return when (t) {
                String::class.java, CharSequence::class.java -> if (v == null || v is JsonNull) null else p?.contentOrNull ?: v.toString()
                Int::class.javaPrimitiveType, Int::class.javaObjectType -> p?.doubleOrNull?.toInt() ?: 0
                Long::class.javaPrimitiveType, Long::class.javaObjectType -> p?.doubleOrNull?.toLong() ?: 0L
                Double::class.javaPrimitiveType, Double::class.javaObjectType -> p?.doubleOrNull ?: 0.0
                Float::class.javaPrimitiveType, Float::class.javaObjectType -> p?.doubleOrNull?.toFloat() ?: 0f
                Boolean::class.javaPrimitiveType, Boolean::class.javaObjectType -> p?.booleanOrNull ?: (p?.contentOrNull == "true")
                else -> if (v == null || v is JsonNull) null else p?.contentOrNull ?: v.toString()
            }
        }
    }
}
