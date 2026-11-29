package mextensionserver

import com.fasterxml.jackson.databind.JsonNode
import mextensionserver.controller.BridgeServices
import mextensionserver.controller.ExtensionHost
import mextensionserver.controller.JsonResponses
import mextensionserver.controller.RpcMapping
import mextensionserver.net.CallContext
import mextensionserver.net.LoopbackNet
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.net.URI
import java.net.http.HttpClient
import java.net.http.WebSocket
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.io.path.deleteRecursively
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** Liveness reports and limits on the loopback socket (J3.2): the periodic status, and at most 8 requests in flight per call. */
class BridgeStatusPushTest {
    private val token = "0123456789abcdef".repeat(4)
    private val appDir = Files.createTempDirectory("bridge-status-test")
    private val ioDir = appDir.resolve("jvm-io").also { Files.createDirectories(it) }
    private val frames = LinkedBlockingQueue<String>()
    private lateinit var ws: WebSocket

    private class Host : ExtensionHost {
        @Volatile
        var action: () -> JsonNode = { JsonResponses.mapper.nodeFactory.textNode("ok") }

        override fun load(
            pkg: String,
            apk: ByteArray,
        ): JsonNode = JsonResponses.mapper.readTree("""{"sources":[]}""")

        override fun unload(pkg: String) {}

        override fun inspect(file: File): JsonNode =
            JsonResponses.mapper.readTree(
                """{"pkg":"com.example.ext","versionCode":1,"libVersion":15,"signerSha256":"${"ab".repeat(
                    32,
                )}","androidPermissions":[],"sources":[]}""",
            )

        override fun call(
            pkg: String,
            sourceKey: String?,
            call: RpcMapping.Call,
        ): JsonNode = action()
    }

    private val host = Host()

    @BeforeTest
    fun start() {
        System.setProperty("ostrel.statusIntervalMs", "150")
        EmbeddedBridge.servicesFactory = { dir -> BridgeServices(host, dir.resolve("jvm-io").toFile(), maxCalls = 4, maxAbandoned = 1) }
        val port = EmbeddedBridge.start(0, appDir.toString(), token)
        ws =
            HttpClient
                .newHttpClient()
                .newWebSocketBuilder()
                .header("Authorization", "Bearer $token")
                .buildAsync(
                    URI("ws://127.0.0.1:$port/host"),
                    object : WebSocket.Listener {
                        private val buf = StringBuilder()

                        override fun onText(
                            w: WebSocket,
                            data: CharSequence,
                            last: Boolean,
                        ): CompletionStage<*>? {
                            buf.append(data)
                            if (last) {
                                frames.add(buf.toString())
                                buf.setLength(0)
                            }
                            w.request(1)
                            return null
                        }

                        override fun onClose(
                            w: WebSocket,
                            code: Int,
                            reason: String,
                        ): CompletionStage<*>? = CompletableFuture.completedFuture(null)
                    },
                ).get(5, TimeUnit.SECONDS)
        ws.request(1)
    }

    @AfterTest
    fun stop() {
        System.clearProperty("ostrel.statusIntervalMs")
        EmbeddedBridge.stop()
        EmbeddedBridge.servicesFactory = null
        runCatching { appDir.deleteRecursively() } // cleanup only: a background thread may still be writing
    }

    private fun send(json: String) = ws.sendText(json, true).get(5, TimeUnit.SECONDS)

    private fun next(seconds: Long = 10): JsonNode =
        JsonResponses.mapper.readTree(assertNotNull(frames.poll(seconds, TimeUnit.SECONDS), "no frame within $seconds s"))

    private fun hello() {
        send("""{"v":1,"t":"hello","id":"h","host":"test","caps":["net"]}""")
        assertEquals("ready", next()["t"].asText())
    }

    @Test
    fun `status is pushed on a timer after hello, with fresh ids`() {
        hello()
        val a = next()
        val b = next()
        assertEquals("status", a["t"].asText())
        assertEquals("status", b["t"].asText())
        assertTrue(a["id"].asText() != b["id"].asText())
        assertTrue(a.has("heapUsedMB") && a.has("heapMaxMB") && a.has("activeCalls"))
    }

    @Test
    fun `nothing is pushed before hello`() {
        Thread.sleep(500)
        assertTrue(frames.isEmpty())
    }

    @Test
    fun `at most 8 requests of one call are in flight, the rest wait`() {
        hello()
        val apk = "x".toByteArray()
        Files.write(ioDir.resolve("a.apk"), apk)
        send(
            """{"v":1,"t":"apk.load","id":"l","pkg":"com.example.ext","file":"a.apk","sha256":"${MessageDigest.getInstance(
                "SHA-256",
            ).digest(apk).joinToString("") { "%02x".format(it) }}"}""",
        )
        while (true) if (next()["id"].asText() == "l") break
        val done = AtomicInteger()
        host.action = {
            val client = LoopbackNet.install(OkHttpClient.Builder()).build()
            val ctx = CallContext.current()!!
            val threads =
                (1..12).map { i ->
                    Thread {
                        CallContext.with(ctx) {
                            client.newCall(Request.Builder().url("https://a.example.invalid/$i").build()).execute().use {
                                done.incrementAndGet()
                            }
                        }
                    }.also { it.start() }
                }
            threads.forEach { it.join() }
            JsonResponses.mapper.nodeFactory.textNode("done ${done.get()}")
        }
        send(
            """{"v":1,"t":"rpc.call","id":"c1","pkg":"com.example.ext","method":"getMangaUrl","args":[{"key":"/m","title":"T"}],"timeoutMs":20000}""",
        )
        val open = LinkedBlockingQueue<String>()
        var maxOpen = 0
        var answered = 0
        val deadline = System.currentTimeMillis() + 20_000
        while (answered < 12 && System.currentTimeMillis() < deadline) {
            val f = frames.poll(200, TimeUnit.MILLISECONDS)?.let { JsonResponses.mapper.readTree(it) } ?: continue
            if (f["t"].asText() == "net.request") {
                open.add(f["id"].asText())
                maxOpen = maxOf(maxOpen, open.size)
                if (open.size == 8) Thread.sleep(300) // hold the 8 open so a 9th would show
                val id = open.poll()
                send("""{"v":1,"t":"net.response","id":"$id","status":200,"headers":[],"finalUrl":"u","body":null}""")
                answered++
            }
        }
        assertEquals(12, answered, "all requests were eventually sent")
        assertTrue(maxOpen <= 8, "at most 8 were open at once, saw $maxOpen")
    }
}
