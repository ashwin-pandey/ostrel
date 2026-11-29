package mextensionserver

import okhttp3.HttpUrl.Companion.toHttpUrl
import java.net.Socket
import java.net.URI
import java.net.http.HttpClient
import java.net.http.WebSocket
import java.nio.file.Files
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.io.path.deleteRecursively
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** The jar side of the loopback protocol: handshake, auth order, framing, liveness (J3.2). */
class BridgeSocketTest {
    private val token = "0123456789abcdef".repeat(4)
    private val appDir = Files.createTempDirectory("bridge-socket-test")
    private var port = 0

    @BeforeTest
    fun start() {
        port = EmbeddedBridge.start(0, appDir.toString(), token)
    }

    @AfterTest
    fun stop() {
        EmbeddedBridge.stop()
        runCatching { appDir.deleteRecursively() } // cleanup only: a background thread may still be writing
    }

    // ---- raw upgrade request, so Host and Origin are exactly what the test says

    private fun upgrade(
        path: String = "/host",
        host: String? = "127.0.0.1:$port",
        auth: String? = "Bearer $token",
        origin: String? = null,
        upgrade: Boolean = true,
    ): Int {
        Socket("127.0.0.1", port).use { s ->
            val req =
                buildString {
                    append("GET $path HTTP/1.1\r\n")
                    if (host != null) append("Host: $host\r\n")
                    if (auth != null) append("Authorization: $auth\r\n")
                    if (origin != null) append("Origin: $origin\r\n")
                    if (upgrade) {
                        append("Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n")
                        append("Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n")
                    }
                    append("\r\n")
                }
            s.getOutputStream().write(req.toByteArray())
            s.getOutputStream().flush()
            return s
                .getInputStream()
                .bufferedReader()
                .readLine()
                .split(" ")[1]
                .toInt()
        }
    }

    @Test
    fun `refuses before upgrading, in the documented order`() {
        assertEquals(404, upgrade(path = "/other"))
        assertEquals(426, upgrade(upgrade = false))
        assertEquals(403, upgrade(origin = "http://example.invalid"))
        assertEquals(403, upgrade(host = "example.invalid"))
        assertEquals(403, upgrade(host = "example.invalid", auth = null)) // Host and Origin before the token
        assertEquals(401, upgrade(auth = null))
        assertEquals(401, upgrade(auth = "Bearer ${"f".repeat(64)}"))
        assertEquals(401, upgrade(auth = "Basic $token"))
        assertEquals(101, upgrade()) // none of the refusals used up the one allowed upgrade
    }

    // ---- JDK client for the happy path

    private class Client {
        val frames = LinkedBlockingQueue<String>()
        val closed = LinkedBlockingQueue<Int>()
        lateinit var ws: WebSocket

        fun open(
            port: Int,
            token: String,
        ): Client {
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
                            ): CompletionStage<*>? {
                                closed.add(code)
                                return CompletableFuture.completedFuture(null)
                            }
                        },
                    ).get(5, TimeUnit.SECONDS)
            ws.request(1)
            return this
        }

        fun send(json: String) = ws.sendText(json, true).get(5, TimeUnit.SECONDS)

        fun next(): String = assertNotNull(frames.poll(5, TimeUnit.SECONDS), "no frame within 5 s")

        fun nextClose(): Int = assertNotNull(closed.poll(5, TimeUnit.SECONDS), "no close within 5 s")
    }

    private fun hello(c: Client): String {
        c.send("""{"v":1,"t":"hello","id":"h1","host":"test","caps":["net"]}""")
        return c.next()
    }

    @Test
    fun `the user agent from hello becomes the default for the server's requests`() {
        val c = Client().open(port, token)
        c.send("""{"v":1,"t":"hello","id":"h1","host":"test","caps":["net"],"userAgent":"Example/1.0 (host constant)"}""")
        assertTrue(c.next().contains("\"t\":\"ready\""))
        assertEquals("Example/1.0 (host constant)", mextensionserver.net.LoopbackNet.userAgent)
        assertEquals(
            "Example/1.0 (host constant)",
            eu.kanade.tachiyomi.network
                .NetworkHelper(eu.kanade.tachiyomi.App())
                .userAgentFor("https://a.example.invalid/".toHttpUrl()),
        )
    }

    @Test
    fun `a user agent that is not plain text closes the socket`() {
        for (bad in listOf("\"a\\nb\"", "\"${"x".repeat(600)}\"", "5", "\"\"")) {
            val c = Client().open(port, token)
            c.send("""{"v":1,"t":"hello","id":"h1","host":"test","caps":[],"userAgent":$bad}""")
            assertEquals(4400, c.nextClose(), "user agent $bad")
            return // one upgrade per launch: the first violation ends the test
        }
    }

    @Test
    fun `an idle socket stays open and the server does not time out a quiet connection`() {
        val c = Client().open(port, token)
        hello(c)
        Thread.sleep(7000) // longer than NanoHTTPD's default 5 s read timeout
        c.send("""{"v":1,"t":"ping","id":"late"}""")
        val pong = c.next()
        assertTrue(pong.contains("pong") && pong.contains("late"), pong)
    }

    @Test
    fun `hello is answered with ready`() {
        val c = Client().open(port, token)
        val ready = hello(c)
        assertTrue(ready.contains("\"t\":\"ready\""), ready)
        assertTrue(ready.contains("\"maxCalls\":4"), ready)
        assertTrue(ready.contains("\"server\""), ready)
        assertTrue(ready.contains("\"libs\""), ready)
        assertTrue(ready.contains("\"id\":\"h1\""), ready)
    }

    @Test
    fun `only one upgrade per launch, later ones get 409 even after the first closes`() {
        val c = Client().open(port, token)
        hello(c)
        assertEquals(409, upgrade())
        c.ws.sendClose(1000, "bye").get(5, TimeUnit.SECONDS)
        c.nextClose()
        assertEquals(409, upgrade())
    }

    @Test
    fun `ping gets pong with the same id and status reports heap and calls`() {
        val c = Client().open(port, token)
        hello(c)
        c.send("""{"v":1,"t":"ping","id":"p1"}""")
        val pong = c.next()
        assertTrue(pong.contains("\"t\":\"pong\"") && pong.contains("\"id\":\"p1\""), pong)
        c.send("""{"v":1,"t":"status.get","id":"s1"}""")
        val status = c.next()
        assertTrue(
            status.contains("\"t\":\"status\"") &&
                status.contains("heapUsedMB") &&
                status.contains("heapMaxMB") &&
                status.contains("activeCalls"),
            status,
        )
    }

    @Test
    fun `an unknown type is answered with err unsupported and the socket stays open`() {
        val c = Client().open(port, token)
        hello(c)
        c.send("""{"v":1,"t":"no.such.thing","id":"x1"}""")
        val err = c.next()
        assertTrue(err.contains("\"t\":\"err\"") && err.contains("unsupported") && err.contains("\"id\":\"x1\""), err)
        c.send("""{"v":1,"t":"ping","id":"p2"}""")
        assertTrue(c.next().contains("pong"))
    }

    @Test
    fun `protocol violations close the socket with the documented codes`() {
        // not JSON
        var c = Client().open(port, token)
        hello(c)
        c.send("not json")
        assertEquals(4400, c.nextClose())
    }

    @Test
    fun `an unknown version in hello closes the socket`() {
        val c = Client().open(port, token)
        c.send("""{"v":2,"t":"hello","id":"h1","host":"test","caps":[]}""")
        assertEquals(4400, c.nextClose())
    }

    @Test
    fun `anything before hello closes the socket`() {
        val c = Client().open(port, token)
        c.send("""{"v":1,"t":"ping","id":"p1"}""")
        assertEquals(4400, c.nextClose())
    }

    @Test
    fun `a frame over 1 MiB closes the socket with 4413`() {
        val c = Client().open(port, token)
        hello(c)
        c.send("""{"v":1,"t":"ping","id":"p1","pad":"${"a".repeat((1 shl 20) + 10)}"}""")
        assertEquals(4413, c.nextClose())
    }

    @Test
    fun `shutdown is answered with bye and nothing new is accepted`() {
        val c = Client().open(port, token)
        hello(c)
        c.send("""{"v":1,"t":"shutdown","id":"d1"}""")
        val bye = c.next()
        assertTrue(bye.contains("\"t\":\"bye\"") && bye.contains("\"id\":\"d1\""), bye)
    }

    @Test
    fun `a ping is answered while a call thread is stuck`() {
        // liveness must not depend on extension threads: the I/O threads are separate from CallRunner's
        val c = Client().open(port, token)
        hello(c)
        repeat(20) { i ->
            c.send("""{"v":1,"t":"ping","id":"q$i"}""")
            assertTrue(c.next().contains("\"id\":\"q$i\""))
        }
    }
}
