package dev.local.ostrel.x7q4m2.ext

import dev.local.ostrel.x7q4m2.AddressPolicy
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.Dns
import okhttp3.HttpUrl
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import java.io.IOException
import java.net.InetAddress
import java.net.UnknownHostException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * Everything an extension's HTTP client is built from. The rules of the app's own network layer apply to extensions too: a name
 * that resolves to a private address is refused as a whole, and the address a connection really went to is checked again before a
 * byte of the answer is read.
 */
object ExtNet {
    const val USER_AGENT = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36"

    /** Where debug builds write one line per request (method, host, path, status). Never set in a release build. */
    @Volatile var trace: ((String) -> Unit)? = null

    /** Passes a bot-protection check in a hidden browser; set when the runtime starts. */
    @Volatile var solver: ChallengeSolver? = null

    class BlockedAddress(message: String) : IOException(message)

    private val lookups = Executors.newFixedThreadPool(8) { r -> Thread(r, "ostrel-ext-dns").apply { isDaemon = true } }

    private val dns = object : Dns {
        override fun lookup(hostname: String): List<InetAddress> {
            val future = lookups.submit<Array<InetAddress>> { InetAddress.getAllByName(hostname) }
            val all = try {
                future.get(10, TimeUnit.SECONDS).toList()
            } catch (e: TimeoutException) {
                future.cancel(true)
                throw UnknownHostException("looking up $hostname took too long")
            } catch (e: ExecutionException) {
                throw (e.cause as? UnknownHostException) ?: UnknownHostException("$hostname has no address")
            }
            if (all.isEmpty()) throw UnknownHostException("$hostname has no address")
            if (all.any { AddressPolicy.isPrivate(it) }) throw BlockedAddress("$hostname resolves to a private address")
            return all
        }
    }

    private val tracer = Interceptor { chain ->
        val t = trace
        val req = chain.request()
        if (t == null) return@Interceptor chain.proceed(req)
        try {
            val res = chain.proceed(req)
            t("${req.method} ${req.url.host}${req.url.encodedPath} -> ${res.code}")
            res
        } catch (e: java.io.IOException) {
            t("${req.method} ${req.url.host}${req.url.encodedPath} failed: ${e.javaClass.simpleName}")
            throw e
        }
    }

    private val checkConnected = Interceptor { chain ->
        val ip = chain.connection()?.socket()?.inetAddress
        if (ip == null || AddressPolicy.isPrivate(ip)) throw BlockedAddress("the connection went to a private or unknown address")
        chain.proceed(chain.request())
    }

    /** The jar every extension client shares: in memory, so a restart forgets sessions. */
    val cookieJar: CookieJar = object : CookieJar {
        private val store = ConcurrentHashMap<String, MutableList<Cookie>>()

        override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
            val list = store.getOrPut(url.host) { java.util.Collections.synchronizedList(ArrayList()) }
            synchronized(list) {
                for (c in cookies) {
                    list.removeAll { it.name == c.name && it.domain == c.domain && it.path == c.path }
                    if (c.expiresAt > System.currentTimeMillis()) list.add(c)
                }
            }
        }

        override fun loadForRequest(url: HttpUrl): List<Cookie> {
            val now = System.currentTimeMillis()
            val out = ArrayList<Cookie>()
            for ((_, list) in store) {
                synchronized(list) {
                    list.removeAll { it.expiresAt <= now }
                    out.addAll(list.filter { it.matches(url) })
                }
            }
            return out
        }
    }

    fun configure(builder: OkHttpClient.Builder): OkHttpClient.Builder = builder
        .dns(dns)
        .proxy(java.net.Proxy.NO_PROXY)
        .addInterceptor(tracer)
        .addNetworkInterceptor(checkConnected)
}
