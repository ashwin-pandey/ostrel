package mextensionserver.net

import eu.kanade.tachiyomi.App
import eu.kanade.tachiyomi.network.NetworkHelper
import okhttp3.Cache
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.io.path.deleteRecursively
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * The server's own client (interceptors and cache configured as extensions expect) over the loopback connection.
 * Cacheable replies of any size must work: OkHttp's response cache wants the TLS certificates of an https reply,
 * which an in-memory connection has none of, so the loopback client has no cache.
 */
class ServerClientLoopbackTest {
    @kotlin.test.BeforeTest
    fun callForTheThread() = CallContext.bind(CallContext.Ctx("test-call", System.nanoTime() + 3_600_000_000_000L, null, "com.example.test"))

    @kotlin.test.AfterTest
    fun noCallAfter() = CallContext.bind(null)

    private val dir = Files.createTempDirectory("server-client-loopback")

    @AfterTest
    fun reset() {
        LoopbackNet.transport = null
        LoopbackNet.loopbackOnly = false
        runCatching { dir.deleteRecursively() } // cleanup only: a background thread may still be writing
    }

    private val json =
        listOf(
            "Date" to "Sun, 29 Nov 2026 12:00:00 GMT",
            "Accept-Ranges" to "bytes",
            "Content-Type" to "application/json; charset=utf-8",
            "Server" to "s",
        )
    private val html =
        listOf(
            "Server" to "s",
            "x-page-cache" to "HIT",
            "Content-Type" to "text/html; charset=UTF-8",
            "Set-Cookie" to "a=1; path=/",
            "Date" to "Sun, 29 Nov 2026 12:00:00 GMT",
            "Cache-Control" to "max-age=600",
            "Vary" to "Accept-Encoding",
        )

    private fun serve(
        size: Int,
        headers: List<Pair<String, String>>,
        inFile: Boolean,
    ) {
        LoopbackNet.ioDir = dir.toFile()
        LoopbackNet.loopbackOnly = true
        LoopbackNet.transport =
            object : NetTransport {
                override fun send(
                    req: NetRequest,
                    timeoutMs: Long,
                    cancelled: () -> Boolean,
                ): NetReply {
                    val body = ByteArray(size) { ('a'.code + it % 20).toByte() }
                    return if (inFile) {
                        NetReply(
                            200,
                            headers,
                            req.url,
                            null,
                            File(dir.toFile(), "r-${System.nanoTime()}.bin").apply {
                                writeBytes(body)
                            },
                        )
                    } else {
                        NetReply(200, headers, req.url, body, null)
                    }
                }
            }
    }

    private fun fetch(
        client: OkHttpClient,
        async: Boolean,
    ): Int {
        val call = client.newCall(Request.Builder().url("https://a.example.invalid/x").build())
        if (!async) return call.execute().use { it.body.string().length }
        val done = CountDownLatch(1)
        var len = -1
        var err: Throwable? = null
        call.enqueue(
            object : okhttp3.Callback {
                override fun onFailure(
                    call: okhttp3.Call,
                    e: java.io.IOException,
                ) {
                    err = e
                    done.countDown()
                }

                override fun onResponse(
                    call: okhttp3.Call,
                    response: okhttp3.Response,
                ) {
                    len = response.body.string().length
                    done.countDown()
                }
            },
        )
        assertTrue(done.await(20, TimeUnit.SECONDS))
        assertNull(err, "the call failed: $err ${err?.suppressed?.toList()}")
        return len
    }

    @Test
    fun `cacheable replies of any size work through the server's own client, sync and async, inline and in a file`() {
        for ((size, headers) in listOf(640_194 to json, 791_596 to html, 91_253 to html, 122_990 to html, 78_621 to html, 10 to html)) {
            for (inFile in listOf(false, true)) {
                serve(size, headers, inFile)
                val client = NetworkHelper(App()).client
                for (async in listOf(false, true)) assertEquals(size, fetch(client, async), "size $size file=$inFile async=$async")
            }
        }
    }

    @Test
    fun `a client that was given a cache by an extension still works over the loopback`() {
        serve(200_000, html, inFile = false)
        val withCache = OkHttpClient.Builder().cache(Cache(dir.resolve("cache").toFile(), 5L * 1024 * 1024))
        val client = LoopbackNet.install(withCache).build()
        assertNull(client.cache)
        assertEquals(200_000, fetch(client, async = false))
        assertEquals(200_000, fetch(client, async = true))
    }

    @Test
    fun `an extension that builds its headers from the default provider sends the host's User-Agent`() {
        val seen = java.util.concurrent.CopyOnWriteArrayList<String>()
        LoopbackNet.ioDir = dir.toFile()
        LoopbackNet.loopbackOnly = true
        LoopbackNet.userAgent = "Host/9.9 (from hello)"
        LoopbackNet.transport =
            object : NetTransport {
                override fun send(
                    req: NetRequest,
                    timeoutMs: Long,
                    cancelled: () -> Boolean,
                ): NetReply {
                    req.headers.filter { it.first.equals("User-Agent", true) }.forEach { seen += it.second }
                    return NetReply(200, emptyList(), req.url, ByteArray(0), null)
                }
            }
        try {
            val network = NetworkHelper(App())
            // what an extension of the reference app does in headersBuilder()
            val own =
                Request
                    .Builder()
                    .url("https://a.example.invalid/x")
                    .header("User-Agent", network.defaultUserAgentProvider())
                    .build()
            network.client
                .newCall(own)
                .execute()
                .close()
            // an extension that sets a literal string of its own still wins
            network.client
                .newCall(
                    Request
                        .Builder()
                        .url("https://a.example.invalid/y")
                        .header("User-Agent", "Literal/1.0")
                        .build(),
                ).execute()
                .close()
            // an extension that sets nothing gets the default, which is the host's
            network.client
                .newCall(Request.Builder().url("https://a.example.invalid/z").build())
                .execute()
                .close()
            assertEquals(listOf("Host/9.9 (from hello)", "Literal/1.0", "Host/9.9 (from hello)"), seen.toList())
            assertEquals("Host/9.9 (from hello)", network.defaultUserAgentProvider())
        } finally {
            LoopbackNet.userAgent = null
        }
    }

    @Test
    fun `without a host User-Agent the upstream default is unchanged`() {
        LoopbackNet.userAgent = null
        assertTrue(NetworkHelper(App()).defaultUserAgentProvider().isNotBlank())
    }
}
