package mextensionserver.net

import mextensionserver.controller.ImageFetcher
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicInteger
import kotlin.io.path.deleteRecursively
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/** fetchImage: the image goes through the extension's own client, so interceptors that rewrite or descramble run (J3.7). */
class ImageFetcherTest {
    @kotlin.test.BeforeTest
    fun callForTheThread() = CallContext.bind(CallContext.Ctx("test-call", System.nanoTime() + 3_600_000_000_000L, null, "com.example.test"))

    @kotlin.test.AfterTest
    fun noCallAfter() = CallContext.bind(null)

    private val dir = Files.createTempDirectory("image-fetcher-test")

    @AfterTest
    fun reset() {
        LoopbackNet.transport = null
        LoopbackNet.loopbackOnly = false
        runCatching { dir.deleteRecursively() } // cleanup only: a background thread may still be writing
    }

    private fun client(
        reply: (NetRequest) -> NetReply,
        configure: OkHttpClient.Builder.() -> Unit = {},
    ): OkHttpClient {
        LoopbackNet.loopbackOnly = true
        LoopbackNet.ioDir = dir.toFile()
        LoopbackNet.transport =
            object : NetTransport {
                override fun send(
                    req: NetRequest,
                    timeoutMs: Long,
                    cancelled: () -> Boolean,
                ) = reply(req)
            }
        return LoopbackNet.install(OkHttpClient.Builder().apply(configure)).build()
    }

    private val request get() = Request.Builder().url("https://img.example.invalid/p1.jpg").build()

    private fun png(
        req: NetRequest,
        body: ByteArray,
        type: String? = "image/png",
    ) = NetReply(
        200,
        listOfNotNull(
            type?.let {
                "Content-Type" to
                    it
            },
        ),
        req.url,
        body,
        null,
    )

    private fun files() = dir.toFile().listFiles()!!.toList()

    @Test
    fun `the body is written to a file in the shared folder with its content type`() {
        val c = client({ png(it, "image bytes".toByteArray()) })
        val f = ImageFetcher.fetch(c, request, dir.toFile())
        assertEquals("image/png", f.mime)
        assertEquals(dir.toFile(), f.file.parentFile)
        assertTrue(f.file.name.matches(Regex("^[A-Za-z0-9_.-]{1,64}$")), f.file.name)
        assertEquals("image bytes", f.file.readText())
    }

    @Test
    fun `an interceptor of the extension rewrites the image before it is saved`() {
        val c =
            client({ png(it, byteArrayOf(1, 2, 3)) }) {
                addInterceptor { chain ->
                    val r: Response = chain.proceed(chain.request())
                    val scrambled = r.body.bytes()
                    r
                        .newBuilder()
                        .body(
                            okhttp3.ResponseBody.create(r.body.contentType(), ByteArray(scrambled.size) { (scrambled[it] + 10).toByte() }),
                        ).build()
                }
            }
        assertEquals(
            listOf<Byte>(11, 12, 13),
            ImageFetcher
                .fetch(c, request, dir.toFile())
                .file
                .readBytes()
                .toList(),
        )
    }

    @Test
    fun `a missing content type becomes octet-stream`() {
        val c = client({ png(it, byteArrayOf(1), type = null) })
        assertEquals("application/octet-stream", ImageFetcher.fetch(c, request, dir.toFile()).mime)
    }

    @Test
    fun `a failed status is an IO error and leaves no file`() {
        val c = client({ NetReply(404, emptyList(), it.url, "no".toByteArray(), null) })
        val e = assertFailsWith<IOException> { ImageFetcher.fetch(c, request, dir.toFile()) }
        assertTrue(e.message!!.contains("404"), e.message)
        assertEquals(emptyList(), files())
    }

    @Test
    fun `a transient status is tried once more`() {
        val calls = AtomicInteger()
        val c =
            client({
                if (calls.incrementAndGet() ==
                    1
                ) {
                    NetReply(503, emptyList(), it.url, ByteArray(0), null)
                } else {
                    png(it, "ok".toByteArray())
                }
            })
        assertEquals("ok", ImageFetcher.fetch(c, request, dir.toFile()).file.readText())
        assertEquals(2, calls.get())
    }

    @Test
    fun `a body over the cap is refused and removed`() {
        val c = client({ png(it, ByteArray(5000)) })
        assertFailsWith<IOException> { ImageFetcher.fetch(c, request, dir.toFile(), maxBytes = 1000) }
        assertEquals(emptyList(), files())
    }

    @Test
    fun `a network failure from the host is an IO error`() {
        val c = client({ throw NetException("blocked", "private address") })
        assertTrue(assertFailsWith<IOException> { ImageFetcher.fetch(c, request, dir.toFile()) }.message!!.contains("blocked"))
        assertEquals(emptyList(), files())
    }
}
