package app.lumina

import okhttp3.Dns
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.dnsoverhttps.DnsOverHttps
import java.net.InetAddress
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit

/**
 * The computer's own DNS first. When it can't find a name, Cloudflare's and then Google's encrypted DNS are asked.
 * Some providers' DNS doesn't answer for raw.githubusercontent.com or for video hosts, and extensions then fail with
 * "No such host is known" although the site itself is reachable.
 * Same as FallbackDns.kt in android/apkhost; the rest of the desktop app uses Chromium (configureHostResolver in main.ts).
 */
object FallbackDns : Dns {
    private val bootstrap: OkHttpClient by lazy {
        OkHttpClient.Builder().connectTimeout(6, TimeUnit.SECONDS).readTimeout(6, TimeUnit.SECONDS).build()
    }
    private val resolvers: List<Dns> by lazy {
        listOf(
            DnsOverHttps.Builder()
                .client(bootstrap)
                .url("https://cloudflare-dns.com/dns-query".toHttpUrl())
                .bootstrapDnsHosts(InetAddress.getByName("1.1.1.1"), InetAddress.getByName("1.0.0.1"))
                .build(),
            DnsOverHttps.Builder()
                .client(bootstrap)
                .url("https://dns.google/dns-query".toHttpUrl())
                .bootstrapDnsHosts(InetAddress.getByName("8.8.8.8"), InetAddress.getByName("8.8.4.4"))
                .build(),
        )
    }

    /** When encrypted DNS last failed too (no connection at all): not asked again for a while, so offline stays quick. */
    @Volatile private var dohFailedAt = 0L

    override fun lookup(hostname: String): List<InetAddress> {
        val first = try {
            return Dns.SYSTEM.lookup(hostname)
        } catch (e: UnknownHostException) {
            e
        }
        if (System.currentTimeMillis() - dohFailedAt < 30_000) throw first
        for (r in resolvers) {
            try {
                val found = r.lookup(hostname)
                if (found.isNotEmpty()) return found
            } catch (_: Exception) {
                // the next resolver
            }
        }
        dohFailedAt = System.currentTimeMillis()
        throw first
    }
}
