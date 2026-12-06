package mextensionserver

import java.net.Socket
import java.net.URI
import java.net.http.HttpClient
import java.net.http.WebSocket
import java.nio.file.Files
import java.security.MessageDigest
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

/**
 * The host's connection can be lost while the app is suspended. A later upgrade (a RESUME) is accepted only with the host's
 * resume secret, which is not the launch token; the jar keeps only its hash.
 */
class BridgeResumeTest {
    private val token = "0123456789abcdef".repeat(4)
    private val secret = "fedcba9876543210".repeat(4)
    private val appDir = Files.createTempDirectory("bridge-resume-test")
    private var port = 0

    @BeforeTest
    fun start() {
        port = EmbeddedBridge.start(0, appDir.toString(), token)
    }

    @AfterTest
    fun stop() {
        EmbeddedBridge.stop()
        runCatching { appDir.deleteRecursively() }
    }

    private fun sha256Hex(text: String): String = MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }

    private class Client {
        val frames = LinkedBlockingQueue<String>()
        val closed = LinkedBlockingQueue<Int>()
        lateinit var ws: WebSocket
        val listener =
            object : WebSocket.Listener {
                private val buf = StringBuilder()

                override fun onText(
                    webSocket: WebSocket,
                    data: CharSequence,
                    last: Boolean,
                ): CompletionStage<*>? {
                    buf.append(data)
                    if (last) {
                        frames.add(buf.toString())
                        buf.setLength(0)
                    }
                    webSocket.request(1)
                    return null
                }

                override fun onClose(
                    webSocket: WebSocket,
                    statusCode: Int,
                    reason: String,
                ): CompletionStage<*>? {
                    closed.add(statusCode)
                    return null
                }

                override fun onError(
                    webSocket: WebSocket,
                    error: Throwable,
                ) {
                    closed.add(-1)
                }
            }

        fun next(): String? = frames.poll(5, TimeUnit.SECONDS)
    }

    private fun connect(
        bearer: String,
        resumeHash: String? = null,
    ): Client? {
        val c = Client()
        val b = HttpClient.newHttpClient().newWebSocketBuilder().header("Authorization", "Bearer $bearer")
        if (resumeHash != null) b.header("X-Ostrel-Resume", resumeHash)
        return try {
            c.ws = b.buildAsync(URI("ws://127.0.0.1:$port/host"), c.listener).get(5, TimeUnit.SECONDS)
            c
        } catch (_: Exception) {
            null
        }
    }

    private fun hello(c: Client): String {
        c.ws.sendText("""{"v":1,"t":"hello","id":"h1","host":"test","caps":["net"]}""", true)
        return assertNotNull(c.next())
    }

    /** A raw upgrade request, so the refusal status is exactly what the jar answered. */
    private fun upgradeStatus(
        auth: String?,
        host: String? = "127.0.0.1:$port",
        origin: String? = null,
        upgrade: Boolean = true,
    ): Int {
        Socket("127.0.0.1", port).use { s ->
            val req =
                buildString {
                    append("GET /host HTTP/1.1\r\n")
                    if (host != null) append("Host: $host\r\n")
                    if (auth != null) append("Authorization: Bearer $auth\r\n")
                    if (origin != null) append("Origin: $origin\r\n")
                    if (upgrade) append("Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n")
                    append("\r\n")
                }
            s.getOutputStream().write(req.toByteArray())
            s.getOutputStream().flush()
            return s.getInputStream().bufferedReader().readLine().split(" ")[1].toInt()
        }
    }

    @Test
    fun `after the connection is lost the host can resume with its secret, and the new connection works`() {
        val first = assertNotNull(connect(token, sha256Hex(secret)))
        assertTrue(hello(first).contains("\"t\":\"ready\""))
        first.ws.sendClose(WebSocket.NORMAL_CLOSURE, "lost").get(5, TimeUnit.SECONDS)
        assertNotNull(first.closed.poll(5, TimeUnit.SECONDS))
        val second = assertNotNull(connect(secret), "the resume was refused")
        assertTrue(hello(second).contains("\"t\":\"ready\""))
        second.ws.sendText("""{"v":1,"t":"ping","id":"p1"}""", true)
        assertTrue(assertNotNull(second.next()).contains("\"t\":\"pong\""))
    }

    @Test
    fun `a resume replaces a connection that is still open, which the jar then closes`() {
        val first = assertNotNull(connect(token, sha256Hex(secret)))
        hello(first)
        val second = assertNotNull(connect(secret))
        assertTrue(hello(second).contains("\"t\":\"ready\""))
        assertNotNull(first.closed.poll(5, TimeUnit.SECONDS), "the old connection was left open")
    }

    @Test
    fun `without the secret nothing resumes, the launch token and a wrong or badly shaped secret are all 409`() {
        val first = assertNotNull(connect(token, sha256Hex(secret)))
        hello(first)
        assertEquals(409, upgradeStatus(token)) // the launch token never works again
        assertEquals(409, upgradeStatus("f".repeat(64)))
        assertEquals(409, upgradeStatus(sha256Hex(secret))) // the hash is not the secret
        assertEquals(409, upgradeStatus("not-hex"))
        assertEquals(409, upgradeStatus(null))
    }

    @Test
    fun `a host that sent no resume secret gets no resume, as before`() {
        val first = assertNotNull(connect(token))
        hello(first)
        first.ws.sendClose(WebSocket.NORMAL_CLOSURE, "x").get(5, TimeUnit.SECONDS)
        assertEquals(409, upgradeStatus(secret))
    }

    @Test
    fun `the secret does nothing before the first upgrade, and a bad hash header gives no resume`() {
        assertEquals(401, upgradeStatus(secret))
        val first = assertNotNull(connect(token, "not-a-hash"))
        hello(first)
        assertEquals(409, upgradeStatus(secret))
    }

    @Test
    fun `a resume still has to come from the right place`() {
        val first = assertNotNull(connect(token, sha256Hex(secret)))
        hello(first)
        assertEquals(426, upgradeStatus(secret, upgrade = false))
        assertEquals(403, upgradeStatus(secret, origin = "http://example.invalid"))
        assertEquals(403, upgradeStatus(secret, host = "example.invalid"))
        assertTrue(hello(assertNotNull(connect(secret))).contains("\"t\":\"ready\""))
    }
}
