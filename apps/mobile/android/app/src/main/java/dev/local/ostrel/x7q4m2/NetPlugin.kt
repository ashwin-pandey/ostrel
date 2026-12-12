package dev.local.ostrel.x7q4m2

import android.util.Base64
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Dispatcher
import okhttp3.Dns
import okhttp3.HttpUrl
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.File
import java.io.IOException
import java.io.InterruptedIOException
import java.net.InetAddress
import java.net.Proxy
import java.net.UnknownHostException
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicReference

/**
 * The only way source requests leave the device (NetPlugin.swift on iOS). Errors reject with one of: BLOCKED_ADDRESS, TIMEOUT,
 * BODY_TOO_LARGE, BAD_URL, NETWORK, ABORTED, PATH_ESCAPE, STORAGE_FULL.
 *
 * The private-address block is a true connect-time block, stronger than on iOS: the name is resolved by our own [Dns], which refuses the
 * whole answer if any address in it is private, so the socket is only ever opened to an address that passed. The address that answered is
 * checked again after the connection, and a response from a private address is discarded. No redirects, no proxy, no cookies, no cache.
 */
@CapacitorPlugin(name = "Net")
class NetPlugin : Plugin() {
    private class NetError(val code: String, message: String) : IOException(message)

    private class Remote { @Volatile var address: String? = null }

    private val maxMemoryBody = 10L * 1024 * 1024
    private val maxFileBody = 50L * 1024 * 1024
    private val deniedHeaders = setOf("host", "content-length", "connection", "transfer-encoding", "upgrade", "accept-encoding")
    private val tokenChars = Regex("^[a-z0-9!#$%&'*+.^_`|~-]+$")
    private val domain = Regex("^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$")
    private val pathAllowed = Regex("[A-Za-z0-9\\-._~!$&'()*+,;=:@/?%]")

    private val lookups = Executors.newFixedThreadPool(8) { r -> Thread(r, "ostrel-dns").apply { isDaemon = true } }
    private val running = HashMap<String, Call>()
    private val cancelled = LinkedHashSet<String>()
    private val earlyCancels = LinkedHashSet<String>()

    private val base: OkHttpClient by lazy {
        val dispatcher = Dispatcher().apply { maxRequests = 64; maxRequestsPerHost = 16 }
        OkHttpClient.Builder()
            .dispatcher(dispatcher)
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .proxy(Proxy.NO_PROXY)
            .protocols(listOf(Protocol.HTTP_2, Protocol.HTTP_1_1))
            .addNetworkInterceptor(Interceptor { chain ->
                // The address the socket really went to: checked before any byte of the response is read, and reported back.
                val remote = chain.request().tag(Remote::class.java)
                val ip = chain.connection()?.socket()?.inetAddress
                if (ip == null || AddressPolicy.isPrivate(ip)) throw NetError("BLOCKED_ADDRESS", "the connection went to a private or unknown address")
                remote?.address = ip.hostAddress?.substringBefore('%')
                chain.proceed(chain.request())
            })
            .build()
    }

    /** Resolves a name within `timeoutMs`; the whole answer is refused when any address in it is private. */
    private fun guardedDns(timeoutMs: Long) = object : Dns {
        override fun lookup(hostname: String): List<InetAddress> {
            val future = lookups.submit<Array<InetAddress>> { InetAddress.getAllByName(hostname) }
            val all = try {
                future.get(timeoutMs, TimeUnit.MILLISECONDS).toList()
            } catch (e: TimeoutException) {
                future.cancel(true)
                throw NetError("TIMEOUT", "looking up $hostname took too long")
            } catch (e: ExecutionException) {
                throw (e.cause as? UnknownHostException) ?: UnknownHostException("$hostname has no address")
            }
            if (all.isEmpty()) throw UnknownHostException("$hostname has no address")
            all.firstOrNull { AddressPolicy.isPrivate(it) }?.let { throw NetError("BLOCKED_ADDRESS", "$hostname resolves to a private address") }
            return all
        }
    }

    // Request checks (the same rules as RequestPolicy.swift)

    private fun sanitize(raw: Map<String, String>): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        for ((rawName, value) in raw) {
            val name = rawName.lowercase()
            if (name in deniedHeaders || name.startsWith("proxy-")) continue
            if (name.isEmpty() || !tokenChars.matches(name)) continue
            if (value.any { it == '\r' || it == '\n' || it == '\u0000' }) continue
            out[name] = value
        }
        return out
    }

    private fun encodePathAndQuery(raw: String): String {
        if (!raw.startsWith("/")) throw NetError("BAD_URL", "path must start with /")
        val bytes = raw.toByteArray(Charsets.UTF_8)
        val out = StringBuilder()
        var i = 0
        fun hex(b: Int) = b in 0x30..0x39 || b in 0x41..0x46 || b in 0x61..0x66
        while (i < bytes.size) {
            val b = bytes[i].toInt() and 0xff
            if (b < 0x21 || b == 0x7f || b == 0x5c || b == 0x23) throw NetError("BAD_URL", "control character, space, backslash or fragment in the path")
            if (b == 0x25) {
                if (i + 2 >= bytes.size || !hex(bytes[i + 1].toInt() and 0xff) || !hex(bytes[i + 2].toInt() and 0xff)) throw NetError("BAD_URL", "malformed % escape")
                out.append(String(bytes, i, 3, Charsets.US_ASCII))
                i += 3
                continue
            }
            if (b >= 0x80) out.append("%%%02X".format(b))
            else if (pathAllowed.matches(b.toChar().toString())) out.append(b.toChar())
            else throw NetError("BAD_URL", "character not allowed in the path")
            i++
        }
        return out.toString()
    }

    private fun buildUrl(scheme: String, host: String, port: Int, pathAndQuery: String): HttpUrl {
        if (scheme != "https") throw NetError("BAD_URL", "only https is allowed")
        if (port != 443) throw NetError("BAD_URL", "only port 443 is allowed")
        if (host.length > 253 || !domain.matches(host)) throw NetError("BAD_URL", "host is not a valid domain name")
        val encoded = encodePathAndQuery(pathAndQuery)
        val q = encoded.indexOf('?')
        val builder = HttpUrl.Builder().scheme("https").host(host)
        if (q >= 0) builder.encodedPath(encoded.substring(0, q)).encodedQuery(encoded.substring(q + 1)) else builder.encodedPath(encoded)
        val url = builder.build()
        if (url.host != host || url.username.isNotEmpty() || url.password.isNotEmpty() || url.fragment != null) {
            throw NetError("BAD_URL", "the rebuilt address does not match the request")
        }
        return url
    }

    private fun reject(call: PluginCall, e: Throwable, id: String, timedOut: Boolean) {
        val wasCancelled = synchronized(running) { cancelled.remove(id) }
        when {
            e is NetError -> call.reject(e.message, e.code)
            wasCancelled && !timedOut -> call.reject("the request was aborted", "ABORTED")
            e is InterruptedIOException || e is TimeoutException -> call.reject("the request timed out", "TIMEOUT")
            e is IOException && (e.message?.contains("ENOSPC") == true || e.message?.contains("No space left") == true) -> call.reject("the device storage is full", "STORAGE_FULL")
            else -> call.reject(e.message ?: "the request failed", "NETWORK")
        }
    }

    @PluginMethod
    fun request(call: PluginCall) {
        val id = call.getString("id")
        val scheme = call.getString("scheme")
        val host = call.getString("host")
        val port = call.getInt("port")
        val path = call.getString("pathAndQuery")
        val method = call.getString("method")
        if (id.isNullOrEmpty() || scheme == null || host == null || port == null || path == null || method == null) {
            return call.reject("id, scheme, host, port, pathAndQuery and method are required", "BAD_URL")
        }
        val headers = HashMap<String, String>()
        val rawHeaders = call.getObject("headers") ?: JSObject()
        for (name in rawHeaders.keys()) {
            val v = rawHeaders.opt(name)
            if (v !is String) return call.reject("header values must be strings", "BAD_URL")
            headers[name] = v
        }
        val body: ByteArray? = call.getString("bodyBase64")?.takeIf { it.isNotEmpty() }?.let {
            try { Base64.decode(it, Base64.DEFAULT) } catch (_: IllegalArgumentException) { return call.reject("bodyBase64 is not base64", "BAD_URL") }
        }
        val timeoutMs = (call.getInt("timeoutMs") ?: 30_000).toLong().coerceAtLeast(1)
        val saveTo = call.getString("saveTo")
        if (method !in listOf("GET", "POST", "HEAD")) return call.reject("method not allowed", "BAD_URL")

        val url: HttpUrl
        val saveTarget: File?
        try {
            url = buildUrl(scheme, host, port, path)
            saveTarget = saveTo?.let { StorageRoot.resolve(context, it) ?: throw NetError("PATH_ESCAPE", "saveTo escapes the storage root") }
        } catch (e: NetError) {
            return call.reject(e.message, e.code)
        }
        val part = saveTarget?.let { File(it.path + ".part") }

        val builder = Request.Builder().url(url).tag(Remote::class.java, Remote())
        for ((k, v) in sanitize(headers)) builder.header(k, v)
        when (method) {
            "POST" -> builder.method("POST", (body ?: ByteArray(0)).toRequestBody(null))
            "HEAD" -> builder.head()
            else -> builder.get()
        }
        val request = builder.build()
        val remote = request.tag(Remote::class.java)!!

        val client = base.newBuilder().dns(guardedDns(minOf(timeoutMs, 15_000))).callTimeout(timeoutMs, TimeUnit.MILLISECONDS).build()
        val okCall = client.newCall(request)
        val startedAt = System.nanoTime()
        val abortedEarly = synchronized(running) {
            if (earlyCancels.remove(id)) true else { running[id] = okCall; false }
        }
        if (abortedEarly) return call.reject("the request was aborted", "ABORTED")

        okCall.enqueue(object : Callback {
            private fun done() { synchronized(running) { running.remove(id) } }
            private fun timedOut() = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt) >= timeoutMs

            override fun onFailure(call2: Call, e: IOException) {
                done()
                part?.delete()
                reject(call, e, id, timedOut())
            }

            override fun onResponse(call2: Call, response: Response) {
                try {
                    response.use { r ->
                        val limit = if (part != null) maxFileBody else maxMemoryBody
                        val bodyBytes: ByteArray?
                        if (part != null) {
                            part.parentFile?.mkdirs()
                            copyLimited(r, part, limit)
                            bodyBytes = null
                        } else {
                            bodyBytes = readLimited(r, limit)
                        }
                        if (part != null && saveTarget != null) {
                            if (!part.renameTo(saveTarget)) {
                                saveTarget.delete()
                                if (!part.renameTo(saveTarget)) throw IOException("could not store the response")
                            }
                        }
                        val out = JSObject()
                        out.put("status", r.code)
                        val headersOut = JSObject()
                        for ((name, values) in r.headers.toMultimap()) headersOut.put(name, JSArray(values))
                        out.put("headers", headersOut)
                        out.put("bodyBase64", if (bodyBytes == null) "" else Base64.encodeToString(bodyBytes, Base64.NO_WRAP))
                        remote.address?.let { out.put("remoteAddress", it) }
                        done()
                        synchronized(running) { cancelled.remove(id) }
                        call.resolve(out)
                    }
                } catch (e: Exception) {
                    done()
                    part?.delete()
                    reject(call, e, id, timedOut())
                }
            }
        })
    }

    private fun readLimited(r: Response, limit: Long): ByteArray {
        val source = (r.body ?: return ByteArray(0)).source()
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(16 * 1024)
        var total = 0L
        val stream = source.inputStream()
        while (true) {
            val n = stream.read(buf)
            if (n < 0) break
            total += n
            if (total > limit) throw NetError("BODY_TOO_LARGE", "the response is larger than 10 MB")
            out.write(buf, 0, n)
        }
        return out.toByteArray()
    }

    private fun copyLimited(r: Response, to: File, limit: Long) {
        val stream = (r.body ?: return).source().inputStream()
        val buf = ByteArray(32 * 1024)
        var total = 0L
        to.outputStream().use { out ->
            while (true) {
                val n = stream.read(buf)
                if (n < 0) break
                total += n
                if (total > limit) throw NetError("BODY_TOO_LARGE", "the response is larger than 50 MB")
                out.write(buf, 0, n)
            }
        }
    }

    @PluginMethod
    fun cancel(call: PluginCall) {
        val id = call.getString("id")
        if (id != null) {
            val target = synchronized(running) {
                val c = running[id]
                if (c == null) {
                    // arrived before its request registered: remembered (bounded, oldest first out); ids are never reused
                    earlyCancels.add(id)
                    while (earlyCancels.size > 256) earlyCancels.remove(earlyCancels.first())
                } else {
                    cancelled.add(id)
                }
                c
            }
            target?.cancel()
        }
        call.resolve()
    }
}
