package mextensionserver

import java.net.Socket
import java.nio.file.Files
import kotlin.io.path.deleteRecursively
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals

class BridgeAuthTest {
    private val token = "0123456789abcdef".repeat(4)
    private val appDir = Files.createTempDirectory("bridge-auth-test")
    private var port = 0

    @BeforeTest
    fun start() {
        port = EmbeddedBridge.start(0, appDir.toString(), token)
    }

    @AfterTest
    fun stop() {
        EmbeddedBridge.stop()
        appDir.deleteRecursively()
    }

    /** Raw HTTP so the test controls Host and Origin exactly. Returns the status code. */
    private fun status(
        path: String = "/",
        vararg headers: String,
        host: String? = "127.0.0.1:$port",
    ): Int {
        Socket("127.0.0.1", port).use { s ->
            val req =
                buildString {
                    append("GET $path HTTP/1.1\r\n")
                    if (host != null) append("Host: $host\r\n")
                    headers.forEach { append("$it\r\n") }
                    append("Connection: close\r\n\r\n")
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
    fun `accepts the right bearer token`() = assertEquals(200, status("/", "Authorization: Bearer $token"))

    @Test
    fun `rejects a missing token with 401`() = assertEquals(401, status("/"))

    @Test
    fun `rejects a wrong token with 401`() = assertEquals(401, status("/", "Authorization: Bearer ${"f".repeat(64)}"))

    @Test
    fun `rejects a token of the wrong length and a wrong scheme with 401`() {
        assertEquals(401, status("/", "Authorization: Bearer short"))
        assertEquals(401, status("/", "Authorization: Basic $token"))
    }

    @Test
    fun `rejects any Origin header with 403 even with the right token`() =
        assertEquals(403, status("/", "Authorization: Bearer $token", "Origin: http://example.invalid"))

    @Test
    fun `rejects a Host other than the bound address with 403`() {
        assertEquals(403, status("/", "Authorization: Bearer $token", host = "example.invalid"))
        assertEquals(403, status("/", "Authorization: Bearer $token", host = "127.0.0.1:${port + 1}"))
    }

    @Test
    fun `checks Host and Origin before the token so a wrong caller learns nothing about it`() =
        assertEquals(403, status("/", host = "example.invalid"))

    @Test
    fun `protects every route including stop and the capabilities`() {
        assertEquals(401, status("/capabilities"))
        assertEquals(401, status("/dalvik"))
        assertEquals(401, status("/stop"))
        assertEquals(true, EmbeddedBridge.isRunning())
    }
}
