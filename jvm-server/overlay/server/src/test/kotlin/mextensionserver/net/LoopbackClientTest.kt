package mextensionserver.net

import okhttp3.Dispatcher
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.io.IOException
import java.net.ConnectException
import java.net.ProtocolException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException
import kotlin.io.path.deleteRecursively
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The jar's only network exit: OkHttp's connection is an in-memory pipe whose far end sends every request to the host (J3.2, net.*). */
class LoopbackClientTest {
    @kotlin.test.BeforeTest
    fun callForTheThread() = CallContext.bind(CallContext.Ctx("test-call", System.nanoTime() + 3_600_000_000_000L, null, "com.example.test"))

    @kotlin.test.AfterTest
    fun noCallAfter() = CallContext.bind(null)

    private val ioDir = Files.createTempDirectory("loopback-net-test")

    private class Fake : NetTransport {
        val seen = CopyOnWriteArrayList<NetRequest>()
        val timeouts = CopyOnWriteArrayList<Long>()

        @Volatile
        var reply: (NetRequest) -> NetReply = { NetReply(200, listOf("Content-Type" to "text/plain"), it.url, "ok".toByteArray(), null) }

        override fun send(
            req: NetRequest,
            timeoutMs: Long,
            cancelled: () -> Boolean,
        ): NetReply {
            seen += req
            timeouts += timeoutMs
            return reply(req)
        }
    }

    private val fake = Fake()

    @AfterTest
    fun reset() {
        LoopbackNet.transport = null
        LoopbackNet.loopbackOnly = false
        CallContext.clearActive()
        runCatching { ioDir.deleteRecursively() } // cleanup only: a background thread may still be writing
    }

    private fun client(dispatcher: Dispatcher? = null): OkHttpClient {
        LoopbackNet.transport = fake
        LoopbackNet.loopbackOnly = true
        LoopbackNet.ioDir = ioDir.toFile()
        return LoopbackNet
            .install(OkHttpClient.Builder().apply { dispatcher?.let { dispatcher(it) } })
            .build()
    }

    /** Every request belongs to a call: these run inside one, as extension code does. */
    private fun get(
        c: OkHttpClient,
        url: String = "https://a.example.invalid/x",
        vararg headers: Pair<String, String>,
    ) = CallContext.with(CallContext.Ctx("test-call", System.nanoTime() + 30_000_000_000L)) {
        c
            .newCall(
                Request
                    .Builder()
                    .url(url)
                    .apply { headers.forEach { (k, v) -> addHeader(k, v) } }
                    .build(),
            ).execute()
    }

    @Test
    fun `sends the request to the host and turns the reply into a response`() {
        fake.reply = { NetReply(200, listOf("Content-Type" to "text/plain", "X-A" to "1"), it.url, "hello".toByteArray(), null) }
        get(client(), headers = arrayOf("X-Test" to "1", "X-Other" to "2")).use { r ->
            assertEquals(200, r.code)
            assertEquals("hello", r.body.string())
            assertEquals("1", r.header("X-A"))
        }
        val sent = fake.seen.single()
        assertEquals("GET", sent.method)
        assertEquals("https://a.example.invalid/x", sent.url)
        assertEquals(listOf("X-Test" to "1", "X-Other" to "2"), sent.headers.filter { it.first.startsWith("X-") })
        assertNull(sent.body)
    }

    @Test
    fun `a small body travels with the request and sets its content type`() {
        val c = client()
        c
            .newCall(
                Request
                    .Builder()
                    .url(
                        "https://a.example.invalid/p",
                    ).post("a=1".toRequestBody("application/x-www-form-urlencoded".toMediaType()))
                    .build(),
            ).execute()
            .close()
        val sent = fake.seen.single()
        assertEquals("POST", sent.method)
        assertEquals("a=1", String(sent.body!!))
        assertTrue(sent.headers.any { it.first.equals("Content-Type", true) && it.second.startsWith("application/x-www-form-urlencoded") })
        assertNull(sent.bodyFile)
    }

    @Test
    fun `a large body is written to the io folder and removed after the call`() {
        val big = ByteArray(100 * 1024) { 7 }
        val c = client()
        var onDisk: ByteArray? = null
        fake.reply = {
            onDisk = it.bodyFile?.readBytes()
            NetReply(200, emptyList(), it.url, ByteArray(0), null)
        }
        c
            .newCall(
                Request
                    .Builder()
                    .url("https://a.example.invalid/p")
                    .post(big.toRequestBody())
                    .build(),
            ).execute()
            .close()
        assertTrue(big.contentEquals(onDisk), "the host saw the body in a file")
        assertEquals(emptyList(), ioDir.toFile().listFiles()!!.toList(), "the body file is gone")
        assertNull(fake.seen.single().body)
    }

    @Test
    fun `a reply body in a file is read, and the file is deleted afterwards`() {
        val file = File(ioDir.toFile(), "r1.bin").apply { writeBytes("from a file".toByteArray()) }
        fake.reply = { NetReply(200, listOf("Content-Type" to "image/png"), it.url, null, file) }
        val r = get(client())
        assertEquals("from a file", r.body.string())
        r.close()
        Thread.sleep(100)
        assertFalse(file.exists(), "the reply file is deleted once it was passed on")
    }

    @Test
    fun `redirects are followed hop by hop, each one a new request to the host`() {
        fake.reply = {
            if (it.url.endsWith(
                    "/a",
                )
            ) {
                NetReply(
                    302,
                    listOf("Location" to "/b"),
                    it.url,
                    ByteArray(0),
                    null,
                )
            } else {
                NetReply(200, emptyList(), it.url, "done".toByteArray(), null)
            }
        }
        get(client(), "https://a.example.invalid/a").use { assertEquals("done", it.body.string()) }
        assertEquals(listOf("https://a.example.invalid/a", "https://a.example.invalid/b"), fake.seen.map { it.url })
    }

    @Test
    fun `a post turns into a get on 302 but keeps its method and body on 307`() {
        fake.reply = {
            when {
                it.url.endsWith("/302") -> NetReply(302, listOf("Location" to "/next"), it.url, ByteArray(0), null)
                it.url.endsWith("/307") -> NetReply(307, listOf("Location" to "/next"), it.url, ByteArray(0), null)
                else -> NetReply(200, emptyList(), it.url, ByteArray(0), null)
            }
        }
        val c = client()
        c
            .newCall(
                Request
                    .Builder()
                    .url("https://a.example.invalid/302")
                    .post("x=1".toRequestBody())
                    .build(),
            ).execute()
            .close()
        assertEquals("GET", fake.seen.last().method)
        assertNull(fake.seen.last().body)
        fake.seen.clear()
        c
            .newCall(
                Request
                    .Builder()
                    .url("https://a.example.invalid/307")
                    .post("x=1".toRequestBody())
                    .build(),
            ).execute()
            .close()
        assertEquals("POST", fake.seen.last().method)
        assertEquals("x=1", String(fake.seen.last().body!!))
    }

    @Test
    fun `a redirect to another host drops the Authorization header`() {
        fake.reply = {
            if (it.url.startsWith(
                    "https://a.",
                )
            ) {
                NetReply(
                    302,
                    listOf("Location" to "https://b.example.invalid/y"),
                    it.url,
                    ByteArray(0),
                    null,
                )
            } else {
                NetReply(200, emptyList(), it.url, ByteArray(0), null)
            }
        }
        get(client(), "https://a.example.invalid/x", "Authorization" to "Bearer secret", "X-Keep" to "1").close()
        val hop = fake.seen.last()
        assertEquals("https://b.example.invalid/y", hop.url)
        // OkHttp drops Authorization across hosts; a Cookie header is the host's to refuse (its gateway deny-lists it)
        assertTrue(hop.headers.none { it.first.equals("Authorization", true) })
        assertTrue(hop.headers.any { it.first == "X-Keep" })
    }

    @Test
    fun `a client that does not follow redirects gets the 302 as it is, and so does a 302 with no Location`() {
        fake.reply = { NetReply(302, listOf("Location" to "/b"), it.url, ByteArray(0), null) }
        client()
            .newBuilder()
            .followRedirects(
                false,
            ).build()
            .newCall(Request.Builder().url("https://a.example.invalid/a").build())
            .execute()
            .use {
                assertEquals(302, it.code)
            }
        assertEquals(1, fake.seen.size)
        fake.seen.clear()
        fake.reply = { NetReply(302, emptyList(), it.url, ByteArray(0), null) }
        get(client()).use { assertEquals(302, it.code) }
        assertEquals(1, fake.seen.size)
    }

    @Test
    fun `interceptors an extension adds to the client still run, above the loopback`() {
        val derived =
            client()
                .newBuilder()
                .addInterceptor { chain ->
                    val r =
                        chain.proceed(
                            chain
                                .request()
                                .newBuilder()
                                .header("X-Added", "yes")
                                .build(),
                        )
                    r.newBuilder().header("X-Seen", "yes").build()
                }.build()
        derived
            .newCall(
                Request.Builder().url("https://a.example.invalid/x").build(),
            ).execute()
            .use { assertEquals("yes", it.header("X-Seen")) }
        assertTrue(
            fake.seen
                .single()
                .headers
                .any { it.first == "X-Added" && it.second == "yes" },
        )
    }

    @Test
    fun `no real connection is made, the address is never resolved`() {
        // a host that cannot exist still works, because nothing resolves or connects
        get(client(), "https://no-such-host.example.invalid/x").close()
        assertEquals("https://no-such-host.example.invalid/x", fake.seen.single().url)
    }

    @Test
    fun `plain http requests are sent as http and the default port is left out`() {
        get(client(), "http://a.example.invalid/x?q=1").close()
        assertEquals("http://a.example.invalid/x?q=1", fake.seen.single().url)
        fake.seen.clear()
        get(client(), "https://a.example.invalid:8443/y").close()
        assertEquals("https://a.example.invalid:8443/y", fake.seen.single().url)
    }

    @Test
    fun `cancelling a call tells the host to stop and ends the call`() {
        val started = CountDownLatch(1)
        val stopped = CountDownLatch(1)
        val c = client()
        LoopbackNet.transport =
            object : NetTransport {
                override fun send(
                    req: NetRequest,
                    timeoutMs: Long,
                    cancelled: () -> Boolean,
                ): NetReply {
                    started.countDown()
                    while (!cancelled()) Thread.sleep(10)
                    stopped.countDown()
                    throw NetException("aborted", "cancelled")
                }
            }
        val call = c.newCall(Request.Builder().url("https://a.example.invalid/x").build())
        val failure =
            java.util.concurrent.atomic
                .AtomicReference<Throwable>()
        val t =
            Thread {
                try {
                    CallContext.with(CallContext.Ctx("cancel-test", System.nanoTime() + 30_000_000_000L)) { call.execute().close() }
                } catch (e: Throwable) {
                    failure.set(e)
                }
            }
        t.start()
        assertTrue(started.await(5, TimeUnit.SECONDS))
        call.cancel()
        assertTrue(stopped.await(5, TimeUnit.SECONDS), "the transport was told")
        t.join(5000)
        assertTrue(failure.get() is IOException)
    }

    @Test
    fun `a reply that is slow beyond the client's read timeout is a timeout`() {
        val c = client().newBuilder().readTimeout(300, TimeUnit.MILLISECONDS).build()
        LoopbackNet.transport =
            object : NetTransport {
                override fun send(
                    req: NetRequest,
                    timeoutMs: Long,
                    cancelled: () -> Boolean,
                ): NetReply {
                    Thread.sleep(2000)
                    return NetReply(200, emptyList(), req.url, ByteArray(0), null)
                }
            }
        assertFailsWith<SocketTimeoutException> { c.newCall(Request.Builder().url("https://a.example.invalid/x").build()).execute() }
    }

    @Test
    fun `headers keep their order and a repeated header stays repeated`() {
        get(client(), "https://a.example.invalid/x", "X-One" to "1", "X-Two" to "2", "X-One" to "3").close()
        val xs =
            fake.seen
                .single()
                .headers
                .filter { it.first.startsWith("X-") }
        assertEquals(listOf("X-One" to "1", "X-Two" to "2", "X-One" to "3"), xs)
    }

    @Test
    fun `the reply status and a repeated reply header come through`() {
        fake.reply =
            {
                NetReply(
                    404,
                    listOf("Set-Cookie" to "a=1", "Set-Cookie" to "b=2", "Content-Type" to "text/html"),
                    it.url,
                    "nope".toByteArray(),
                    null,
                )
            }
        get(client()).use { r ->
            assertEquals(404, r.code)
            assertEquals(listOf("a=1", "b=2"), r.headers("Set-Cookie"))
            assertEquals("nope", r.body.string())
        }
    }

    @Test
    fun `a HEAD request gets its headers and no body`() {
        fake.reply = { NetReply(200, listOf("Content-Length" to "99", "X-A" to "1"), it.url, ByteArray(0), null) }
        client()
            .newCall(
                Request
                    .Builder()
                    .url("https://a.example.invalid/x")
                    .head()
                    .build(),
            ).execute()
            .use { r ->
                assertEquals(200, r.code)
                assertEquals("1", r.header("X-A"))
                assertEquals("", r.body.string())
            }
    }

    @Test
    fun `an endless redirect chain stops`() {
        fake.reply = { NetReply(302, listOf("Location" to "/again"), it.url, ByteArray(0), null) }
        val e = assertFailsWith<ProtocolException> { get(client()).close() }
        assertTrue(e.message!!.contains("Too many follow-up"), e.message)
    }

    @Test
    fun `the host's error codes become the matching IO exceptions`() {
        fun failWith(code: String) {
            fake.reply = { throw NetException(code, "from the host") }
        }
        failWith("timeout")
        assertFailsWith<SocketTimeoutException> { get(client()) }
        failWith("dns")
        assertFailsWith<UnknownHostException> { get(client()) }
        failWith("tls")
        assertFailsWith<SSLException> { get(client()) }
        failWith("blocked")
        assertTrue(assertFailsWith<IOException> { get(client()) }.message!!.contains("blocked"))
        failWith("network")
        assertFailsWith<IOException> { get(client()) }
    }

    @Test
    fun `without a host connection a loopback-only jar fails closed and does not open its own connection`() {
        val c = client()
        LoopbackNet.transport = null
        val e = assertFailsWith<IOException> { get(c, "http://a.example.invalid/") }
        assertFalse(e is ConnectException, "it must not try the network itself")
        assertTrue(e.message!!.contains("not connected"))
    }

    @Test
    fun `outside loopback-only mode the client is left alone and uses the normal network stack`() {
        LoopbackNet.loopbackOnly = false
        val c = LoopbackNet.install(OkHttpClient.Builder()).build()
        assertFailsWith<ConnectException> { get(c, "http://127.0.0.1:1/") }
    }

    @Test
    fun `the timeout sent to the host is at most the time left in the owning call`() {
        CallContext.with(CallContext.Ctx("c1", System.nanoTime() + 2_000_000_000L)) {
            client().newCall(Request.Builder().url("https://a.example.invalid/x").build()).execute().close()
        }
        assertTrue(fake.timeouts.single() in 1..2000, "timeout was ${fake.timeouts}")
    }

    @Test
    fun `the owning call id follows the request onto OkHttp's own threads`() {
        val c = client(dispatcher = Dispatcher(ContextExecutor.newPool()))
        val done = CountDownLatch(1)
        CallContext.with(CallContext.Ctx("c-async", System.nanoTime() + 5_000_000_000L)) {
            c.newCall(Request.Builder().url("https://a.example.invalid/x").build()).enqueue(
                object : okhttp3.Callback {
                    override fun onFailure(
                        call: okhttp3.Call,
                        e: IOException,
                    ) = done.countDown()

                    override fun onResponse(
                        call: okhttp3.Call,
                        response: okhttp3.Response,
                    ) {
                        response.close()
                        done.countDown()
                    }
                },
            )
        }
        assertTrue(done.await(5, TimeUnit.SECONDS))
        assertEquals("c-async", fake.seen.single().callId)
    }
}
