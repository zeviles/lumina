package eu.kanade.tachiyomi.network.interceptor

/*
 * Copyright (C) Contributors to the Suwayomi project
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import anitester.bridge.Host
import com.microsoft.playwright.Browser
import com.microsoft.playwright.Page
import com.microsoft.playwright.Route
import com.microsoft.playwright.options.WaitForSelectorState
import eu.kanade.tachiyomi.network.PersistentCookieStore
import io.github.oshai.kotlinlogging.KotlinLogging
import okhttp3.Cookie
import okhttp3.HttpUrl
import okhttp3.Headers
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import playwright.utils.PlaywrightStatics
import playwright.utils.PlaywrightStatics.browser
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import java.io.IOException
import kotlin.time.Duration.Companion.seconds
import kotlin.time.DurationUnit

class CloudflareInterceptor(
    private val cookieJar: PersistentCookieStore,
) : Interceptor {
    private val logger = KotlinLogging.logger {}
    private val cfClearance by lazy { CFClearance(cookieJar) }

    // Lumina: no lock here. It used to make every request of every extension wait for the one before it;
    // Lumina itself makes sure one site's check is only solved once at a time.
    override fun intercept(chain: Interceptor.Chain): Response {
        val originalRequest = chain.request()

        logger.trace { "CloudflareInterceptor is being used." }

        // Sites whose Cloudflare check turns Java away even with a valid clearance: Lumina's browser engine
        // (which passed the check) makes these requests.
        if (!PlaywrightStatics.enabled && browserHosts.containsKey(originalRequest.url.host)) return viaLumina(originalRequest)

        val originalResponse = chain.proceed(chain.request())

        // Check if Cloudflare anti-bot is on
        if (!isChallenge(originalResponse)) {
            return originalResponse
        }

        logger.debug { "Cloudflare anti-bot is on, CloudflareInterceptor is kicking in..." }

        // Lumina: the app passes the check in its own browser window (hidden unless the site wants a click)
        // and hands back the cookies, like Aniyomi's WebView. Playwright is only used with -Dlumina.cf=playwright.
        if (!PlaywrightStatics.enabled) {
            originalResponse.close()
            val retry = cfClearance.applyCookies(originalRequest, solveInLumina(originalRequest))
            val res = chain.proceed(retry)
            if (!isChallenge(res)) return res
            res.close()
            // Cloudflare checks more than the cookie (how the connection itself looks): Java's doesn't pass,
            // a browser's does. From now on this site's requests go through Lumina's browser engine.
            browserHosts[originalRequest.url.host] = true
            return viaLumina(originalRequest)
        }

        return try {
            originalResponse.close()
            cookieJar.remove(originalRequest.url.toUri())

            val request = cfClearance.resolveWithWebView(originalRequest)

            chain.proceed(request)
        } catch (e: Exception) {
            // Because OkHttp's enqueue only handles IOExceptions, wrap the exception so that
            // we don't crash the entire app
            throw IOException(e)
        }
    }

    /**
     * Makes the request with Lumina's browser engine (same network stack and cookies as the window that passed
     * the check). Lumina passes a new check by itself if one comes up there.
     */
    private fun viaLumina(request: Request): Response {
        val body = request.body?.let { b -> Buffer().also { b.writeTo(it) }.readByteArray() }
        val result = try {
            Host.ask(
                "fetch",
                buildJsonObject {
                    put("url", request.url.toString())
                    put("method", request.method)
                    putJsonObject("headers") {
                        for ((k, v) in request.headers) put(k, v)
                        request.body?.contentType()?.let { if (request.header("Content-Type") == null) put("Content-Type", it.toString()) }
                    }
                    if (body != null) put("body", Base64.getEncoder().encodeToString(body))
                    putJsonArray("cookies") {
                        for (c in cookieJar.get(request.url)) {
                            add(
                                buildJsonObject {
                                    put("name", c.name)
                                    put("value", c.value)
                                    put("domain", c.domain)
                                    put("path", c.path)
                                },
                            )
                        }
                    }
                },
                timeoutMs = 300_000,
            ).jsonObject
        } catch (e: IOException) {
            throw IOException("${request.url.host} is behind a Cloudflare check: ${e.message}", e)
        }
        val headers = Headers.Builder()
        (result["headers"] as? JsonObject)?.forEach { (k, v) ->
            // The body arrives decoded, so its encoding and length headers no longer apply.
            if (!k.equals("content-encoding", true) && !k.equals("content-length", true)) {
                (v as? JsonPrimitive)?.contentOrNull?.let { headers.addUnsafeNonAscii(k, it) }
            }
        }
        val bytes = Base64.getDecoder().decode(result["body"]?.jsonPrimitive?.contentOrNull ?: "")
        val cookies = parseCookies(result, request)
        if (cookies.isNotEmpty()) cookieJar.addAll(request.url, cookies)
        val status = result["status"]!!.jsonPrimitive.int
        return Response.Builder()
            .request(request)
            .protocol(Protocol.HTTP_1_1)
            .code(status)
            .message(result["statusText"]?.jsonPrimitive?.contentOrNull ?: "")
            .headers(headers.build())
            .body(bytes.toResponseBody(headers.get("Content-Type")?.toMediaTypeOrNull()))
            .build()
    }

    private fun isChallenge(r: Response) =
        r.code in ERROR_CODES && (r.header("cf-mitigated") == "challenge" || r.header("Server") in SERVER_CHECK)

    /** Asks Lumina to pass the check with the same User-Agent as this request (the clearance is tied to it). */
    private fun solveInLumina(request: Request): List<Cookie> {
        val ua = request.header("User-Agent") ?: PlaywrightStatics.userAgent
        val result = try {
            Host.ask(
                "cf",
                buildJsonObject {
                    put("url", request.url.toString())
                    put("userAgent", ua)
                },
                timeoutMs = 300_000,
            ).jsonObject
        } catch (e: IOException) {
            throw IOException("${request.url.host} is behind a Cloudflare check: ${e.message}", e)
        }
        return parseCookies(result, request)
    }

    private fun parseCookies(result: JsonObject, request: Request): List<Cookie> {
        fun field(o: Any?, k: String) = ((o as? Map<*, *>)?.get(k) as? JsonPrimitive)
        return (result["cookies"]?.jsonArray ?: return emptyList()).mapNotNull { c ->
            val name = field(c, "name")?.contentOrNull ?: return@mapNotNull null
            val domain = field(c, "domain")?.contentOrNull?.removePrefix(".") ?: request.url.host
            Cookie.Builder()
                .name(name)
                .value(field(c, "value")?.contentOrNull ?: "")
                .domain(domain)
                .path(field(c, "path")?.contentOrNull ?: "/")
                .expiresAt(field(c, "expires")?.doubleOrNull?.let { (it * 1000).toLong() } ?: Long.MAX_VALUE)
                .apply {
                    if (field(c, "secure")?.booleanOrNull == true) secure()
                    if (field(c, "httpOnly")?.booleanOrNull == true) httpOnly()
                }.build()
        }
    }

    companion object {
        /** Hosts whose requests go through Lumina's browser engine (see viaLumina). */
        private val browserHosts = ConcurrentHashMap<String, Boolean>()
        private val ERROR_CODES = listOf(403, 503)
        private val SERVER_CHECK = arrayOf("cloudflare-nginx", "cloudflare")
    }
}

/*
 * This class is ported from https://github.com/vvanglro/cf-clearance
 * The original code is licensed under Apache 2.0
*/
class CFClearance(
    private val cookieJar: PersistentCookieStore,
) {
    private val logger = KotlinLogging.logger {}

    private val defaultOptions by lazy { PlaywrightStatics.launchOptions }

    fun resolveWithWebView(originalRequest: Request): Request {
        val url = originalRequest.url.toString()

        logger.debug { "resolveWithWebView($url)" }

        val cookies = PlaywrightStatics.playwrightInstance.let { playwright ->
            playwright.browser().launch(defaultOptions).use { browser ->
                val ctxOptions = Browser.NewContextOptions().apply {
                    originalRequest.header("User-Agent")
                        ?.let(::setUserAgent)
                }

                browser.newContext(ctxOptions).use { browserContext ->
                    browserContext.newPage().use { getCookies(it, url) }
                }
            }
        }

        return applyCookies(originalRequest, cookies)
    }

    /** Saves the cookies and returns the request with them merged into its Cookie header. */
    fun applyCookies(originalRequest: Request, cookies: List<Cookie>): Request {
        // Copy cookies to cookie store
        cookies.map {
            cookieJar.addAll(
                url = HttpUrl.Builder()
                    .scheme("http")
                    .host(it.domain)
                    .build(),
                cookies = cookies,
            )
        }
        // Merge new and existing cookies for this request
        // Find the cookies that we need to merge into this request
        val convertedForThisRequest = cookies.filter {
            it.matches(originalRequest.url)
        }
        // Extract cookies from current request
        val existingCookies = Cookie.parseAll(
            originalRequest.url,
            originalRequest.headers,
        )
        // Filter out existing values of cookies that we are about to merge in
        val filteredExisting = existingCookies.filter { existing ->
            convertedForThisRequest.none { converted -> converted.name == existing.name }
        }
        logger.trace { "Existing cookies" }
        logger.trace { existingCookies.joinToString("; ") }
        val newCookies = filteredExisting + convertedForThisRequest
        logger.trace { "New cookies" }
        logger.trace { newCookies.joinToString("; ") }
        return originalRequest.newBuilder()
            .header("Cookie", newCookies.joinToString("; ") { "${it.name}=${it.value}" })
            .build()
    }

    private fun getCookies(page: Page, url: String): List<Cookie> {
        applyStealthInitScripts(page)
        page.route("**") { route ->
            val resp = route.fetch()
            // Fix https://github.com/microsoft/playwright/issues/21780
            val headers = resp.headers().apply {
                remove("cross-origin-embedder-policy")
                remove("cross-origin-opener-policy")
                remove("cross-origin-resource-policy")
                remove("origin-agent-cluster")
                remove("referrer-policy")
                remove("x-frame-options")
                remove("sec-fetch-site")
                remove("sec-fetch-mode")
                remove("sec-fetch-dest")
                remove("sec-fetch-user")
                remove("upgrade-insecure-requests")
            }

            route.fulfill(Route.FulfillOptions().setResponse(resp).setHeaders(headers))
        }
        page.navigate(url)
        val challengeResolved = waitForChallengeResolve(page)

        return if (challengeResolved) {
            val cookies = page.context().cookies()

            logger.debug {
                val userAgent = page.evaluate("() => {return navigator.userAgent}")
                "Playwright User-Agent is $userAgent"
            }

            // Convert PlayWright cookies to OkHttp cookies
            cookies.map {
                Cookie.Builder()
                    .domain(it.domain.removePrefix("."))
                    .expiresAt(it.expires?.run { times(1000).toLong() } ?: Long.MAX_VALUE)
                    .name(it.name)
                    .path(it.path)
                    .value(it.value).apply {
                        if (it.httpOnly) httpOnly()
                        if (it.secure) secure()
                    }.build()
            }
        } else {
            logger.debug { "Cloudflare challenge failed to resolve" }
            throw CloudflareBypassException()
        }
    }

    // ref: https://github.com/vvanglro/cf-clearance/blob/44124a8f06d8d0ecf2bf558a027082ff88dab435/cf_clearance/stealth.py#L18
    private val stealthInitScripts by lazy {
        arrayOf(
            "/cloudflare-js/canvas.fingerprinting.js",
            "/cloudflare-js/chrome.global.js",
            "/cloudflare-js/emulate.touch.js",
            "/cloudflare-js/navigator.permissions.js",
            "/cloudflare-js/navigator.webdriver.js",
            "/cloudflare-js/chrome.runtime.js",
            "/cloudflare-js/chrome.plugin.js",
        ).map { javaClass.getResource(it)!!.readText() }
    }

    // ref: https://github.com/vvanglro/cf-clearance/blob/44124a8f06d8d0ecf2bf558a027082ff88dab435/cf_clearance/stealth.py#L76
    private fun applyStealthInitScripts(page: Page) {
        stealthInitScripts.forEach(page::addInitScript)
    }

    // ref: https://github.com/vvanglro/cf-clearance/blob/44124a8f06d8d0ecf2bf558a027082ff88dab435/cf_clearance/retry.py#L21
    private fun waitForChallengeResolve(page: Page): Boolean {
        // sometimes the user has to solve the captcha challenge manually, potentially wait a long time
        val waitOptions = Page.WaitForSelectorOptions().apply {
            timeout = 5.seconds.toDouble(DurationUnit.MILLISECONDS)
            state = WaitForSelectorState.DETACHED
        }

        val query = ".main-content > #challenge-stage"
        val turnstileTexts = setOf("turnstile", "challenge")
        var success = false

        repeat(10) {
            success = runCatching { page.querySelector(query) }.getOrNull() == null

            if (success) return success

            runCatching {
                // Turnstile challenge
                page.mainFrame().childFrames().forEach { frame ->
                    val url = frame.url()
                    if (turnstileTexts.all(url::contains)) {
                        frame.querySelector("label.ctp-checkbox-label")
                            ?.querySelector("area, input")
                            ?.also { elem ->
                                val box = elem.boundingBox()
                                page.mouse().click(box.x + box.width / 2, box.y + box.height / 2)
                            }
                    }
                }

                page.waitForSelector(query, waitOptions)
                success = true
            }
        }

        return success
    }

    private class CloudflareBypassException : Exception()
}
