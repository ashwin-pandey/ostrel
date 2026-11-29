package mextensionserver

import com.fasterxml.jackson.databind.JsonNode
import mextensionserver.controller.BridgeServices
import mextensionserver.controller.ExtensionHost
import mextensionserver.controller.JsonResponses
import mextensionserver.controller.RpcMapping
import mextensionserver.net.LoopbackNet
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.net.URI
import java.net.http.HttpClient
import java.net.http.WebSocket
import java.nio.file.Files
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.io.path.deleteRecursively
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** net.request and its answers over the loopback socket: the extension's own OkHttp client, no real connection (J3.2). */
class BridgeNetTest {
    private val token = "0123456789abcdef".repeat(4)
    private val appDir = Files.createTempDirectory("bridge-net-test")
    private val ioDir = appDir.resolve("jvm-io").also { Files.createDirectories(it) }
    private lateinit var ws: WebSocket
    private val frames = LinkedBlockingQueue<String>()

    /** The extension: it fetches one address with an OkHttp client built the way the server builds its own. */
    private class Fetching : ExtensionHost {
        @Volatile
        var action: (
            OkHttpClient,
        ) -> String = { c -> c.newCall(Request.Builder().url("https://a.example.invalid/p").build()).execute().use { it.body.string() } }

        override fun load(
            pkg: String,
            apk: ByteArray,
        ): JsonNode = JsonResponses.mapper.readTree("""{"name":"X","versionName":"1","versionCode":1,"sources":[]}""")

        override fun unload(pkg: String) {}

        override fun inspect(file: File): JsonNode =
            JsonResponses.mapper.readTree(
                """{"pkg":"com.example.ext","versionCode":1,"libVersion":15,"signerSha256":"${"cd".repeat(
                    32,
                )}","androidPermissions":[],"sources":[]}""",
            )

        override fun call(
            pkg: String,
            sourceKey: String?,
            call: RpcMapping.Call,
        ): JsonNode {
            val client = LoopbackNet.install(OkHttpClient.Builder()).build()
            return JsonResponses.mapper.nodeFactory.textNode(action(client))
        }
    }

    private val host = Fetching()

    @BeforeTest
    fun start() {
        EmbeddedBridge.servicesFactory = { dir -> BridgeServices(host, dir.resolve("jvm-io").toFile(), maxCalls = 2, maxAbandoned = 1) }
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
        send("""{"v":1,"t":"hello","id":"h","host":"test","caps":["net"]}""")
        assertEquals("ready", next()["t"].asText())
        val apk = "apk".toByteArray()
        Files.write(ioDir.resolve("a.apk"), apk)
        send(
            """{"v":1,"t":"apk.load","id":"l","pkg":"com.example.ext","file":"a.apk","sha256":"${MessageDigest.getInstance(
                "SHA-256",
            ).digest(apk).joinToString("") { "%02x".format(it) }}"}""",
        )
        assertTrue(next()["ok"].asBoolean())
    }

    @AfterTest
    fun stop() {
        EmbeddedBridge.stop()
        EmbeddedBridge.servicesFactory = null
        runCatching { appDir.deleteRecursively() } // cleanup only: a background thread may still be writing
    }

    private fun send(json: String) = ws.sendText(json, true).get(5, TimeUnit.SECONDS)

    private fun next(seconds: Long = 10): JsonNode =
        JsonResponses.mapper.readTree(assertNotNull(frames.poll(seconds, TimeUnit.SECONDS), "no frame within $seconds s"))

    private fun callUrl(
        id: String,
        timeoutMs: Long = 5000,
    ) = send(
        """{"v":1,"t":"rpc.call","id":"$id","pkg":"com.example.ext","method":"getMangaUrl","args":[{"key":"/m","title":"T"}],"timeoutMs":$timeoutMs}""",
    )

    private fun b64(s: String) = Base64.getEncoder().encodeToString(s.toByteArray())

    @Test
    fun `an extension request goes to the host as net request and the answer comes back`() {
        callUrl("c1")
        val req = next()
        assertEquals("net.request", req["t"].asText())
        assertEquals("c1", req["callId"].asText())
        assertEquals("GET", req["method"].asText())
        assertEquals("https://a.example.invalid/p", req["url"].asText())
        assertEquals("manual", req["redirect"].asText())
        assertTrue(req["timeoutMs"].asLong() in 1..5000)
        assertTrue(req["headers"].isArray && req["headers"].all { it.isArray && it.size() == 2 })
        send(
            """{"v":1,"t":"net.response","id":"${req["id"].asText()}","status":200,"headers":[["Content-Type","text/plain"]],"finalUrl":"https://a.example.invalid/p","body":{"b64":"${b64(
                "page text",
            )}"}}""",
        )
        val r = next()
        assertEquals("rpc.result", r["t"].asText())
        assertEquals("c1", r["id"].asText())
        assertEquals("page text", r["value"].asText())
    }

    @Test
    fun `the request frame names the package of the call, taken from the call and not from anything the extension passes`() {
        callUrl("c1")
        val req = next()
        assertEquals("c1", req["callId"].asText())
        assertEquals("com.example.ext", req["pkg"].asText())
        send("""{"v":1,"t":"net.response","id":"${req["id"].asText()}","status":200,"headers":[],"finalUrl":"u","body":null}""")
        assertEquals("rpc.result", next()["t"].asText())
    }

    @Test
    fun `a request made with a call context the jar never issued is refused and sends no frame`() {
        host.action = { _ ->
            val forged = mextensionserver.net.CallContext.Ctx("c1", System.nanoTime() + 5_000_000_000L, null, "com.example.other")
            try {
                LoopbackNet.transport!!.send(mextensionserver.net.NetRequest(forged, "GET", "https://a.example.invalid/p", emptyList(), null), 2000) { false }
                "sent"
            } catch (e: java.io.IOException) {
                "refused"
            }
        }
        callUrl("c1")
        val r = next()
        assertEquals("refused", r["value"].asText(), "no net.request frame must precede this: $r")
    }

    @Test
    fun `an oversized request fails locally, sends no frame, and the next request still works (N-03)`() {
        var calls = 0
        host.action = { c ->
            calls++
            if (calls == 1) {
                val b = Request.Builder().url("https://a.example.invalid/p")
                repeat(200) { i -> b.addHeader("X-Big-$i", "v".repeat(8 * 1024)) }
                try {
                    c.newCall(b.build()).execute().close()
                    "sent"
                } catch (e: java.io.IOException) {
                    "refused"
                }
            } else {
                c.newCall(Request.Builder().url("https://a.example.invalid/p").build()).execute().use { it.body.string() }
            }
        }
        callUrl("c1")
        val first = next()
        assertEquals("refused", first["value"]?.asText(), "an oversized request must not reach the host: $first")
        callUrl("c2")
        val req = next()
        assertEquals("net.request", req["t"].asText())
        assertTrue(req.toString().length < 256 * 1024)
        send("""{"v":1,"t":"net.response","id":"${req["id"].asText()}","status":200,"headers":[],"finalUrl":"u","body":{"b64":"${b64("fine")}"}}""")
        assertEquals("fine", next()["value"].asText())
    }

    @Test
    fun `a long address or too many headers are refused, a normal large request is not`() {
        var mode = 0
        host.action = { c ->
            val b = Request.Builder()
            when (mode) {
                0 -> b.url("https://a.example.invalid/" + "p".repeat(20_000))
                1 -> {
                    b.url("https://a.example.invalid/p")
                    repeat(150) { i -> b.addHeader("X-$i", "v") }
                }
                else -> {
                    b.url("https://a.example.invalid/p")
                    repeat(20) { i -> b.addHeader("X-$i", "v".repeat(1000)) }
                }
            }
            try {
                c.newCall(b.build()).execute().close()
                "sent"
            } catch (e: java.io.IOException) {
                "refused"
            }
        }
        mode = 0
        callUrl("c1")
        assertEquals("refused", next()["value"].asText())
        mode = 1
        callUrl("c2")
        assertEquals("refused", next()["value"].asText())
        mode = 2
        callUrl("c3")
        val req = next()
        assertEquals("net.request", req["t"].asText(), "20 headers of 1000 bytes are an ordinary request: $req")
        send("""{"v":1,"t":"net.response","id":"${req["id"].asText()}","status":200,"headers":[],"finalUrl":"u","body":null}""")
        assertEquals("sent", next()["value"].asText())
    }

    @Test
    fun `a reply body in a file of the shared folder is read and the file is removed`() {
        callUrl("c1")
        val req = next()
        File(ioDir.toFile(), "r1.bin").writeText("big page")
        send(
            """{"v":1,"t":"net.response","id":"${req["id"].asText()}","status":200,"headers":[],"finalUrl":"https://a.example.invalid/p","body":{"file":"r1.bin","bytes":8}}""",
        )
        assertEquals("big page", next()["value"].asText())
        Thread.sleep(100)
        assertFalse(File(ioDir.toFile(), "r1.bin").exists())
    }

    @Test
    fun `a large request body goes by file, and the file is gone after the call`() {
        host.action = { c ->
            c
                .newCall(
                    Request
                        .Builder()
                        .url("https://a.example.invalid/p")
                        .post(
                            ByteArray(100 * 1024) {
                                1
                            }.toRequestBody(),
                        ).build(),
                ).execute()
                .use { it.body.string() }
        }
        callUrl("c1")
        val req = next()
        assertEquals("POST", req["method"].asText())
        val name = req["body"]["file"].asText()
        val f = File(ioDir.toFile(), name)
        assertTrue(f.isFile && f.length() == 100L * 1024, "the host can read the body")
        send("""{"v":1,"t":"net.response","id":"${req["id"].asText()}","status":200,"headers":[],"finalUrl":"u","body":null}""")
        assertEquals("rpc.result", next()["t"].asText())
        Thread.sleep(100)
        assertFalse(f.exists())
    }

    @Test
    fun `a net error from the host fails the call as a net error`() {
        callUrl("c1")
        val req = next()
        send("""{"v":1,"t":"net.err","id":"${req["id"].asText()}","code":"blocked","message":"private address"}""")
        val r = next()
        assertEquals("c1", r["id"].asText())
        assertEquals("net_error", r["error"]["code"].asText())
        assertTrue(r["error"]["message"].asText().contains("blocked"))
    }

    @Test
    fun `cancelling the call tells the host to abort the request`() {
        callUrl("c1", timeoutMs = 60_000)
        val req = next()
        send("""{"v":1,"t":"rpc.cancel","id":"x","target":"c1"}""")
        // the abort and the result are separate frames and may arrive in either order
        val two = listOf(next(), next())
        val a = two.single { it["t"].asText() == "net.abort" }
        assertEquals(req["id"].asText(), a["target"].asText())
        val r = two.single { it["t"].asText() == "rpc.result" }
        assertEquals("c1", r["id"].asText())
        assertEquals("aborted", r["error"]["code"].asText())
    }

    @Test
    fun `the host not answering within the timeout ends the call with a timeout`() {
        callUrl("c1", timeoutMs = 300)
        val req = next()
        val two = listOf(next(), next())
        val abort = two.single { it["t"].asText() == "net.abort" }
        assertEquals(req["id"].asText(), abort["target"].asText())
        assertEquals("timeout", two.single { it["t"].asText() == "rpc.result" }["error"]["code"].asText())
    }
}
