package mextensionserver

import java.net.Socket
import java.nio.file.Files
import kotlin.io.path.deleteRecursively
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals

/** The embedded jar serves one thing: the loopback socket at /host. No other HTTP route exists, token or not. */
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
        runCatching { appDir.deleteRecursively() } // cleanup only: a background thread may still be writing
    }

    private fun status(
        method: String,
        path: String,
        vararg headers: String,
    ): Int {
        Socket("127.0.0.1", port).use { s ->
            val req =
                buildString {
                    append("$method $path HTTP/1.1\r\nHost: 127.0.0.1:$port\r\n")
                    headers.forEach { append("$it\r\n") }
                    append("Content-Length: 0\r\nConnection: close\r\n\r\n")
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
    fun `the old HTTP routes are gone, with the token and without`() {
        for (path in listOf("/", "/capabilities", "/dalvik", "/stop", "/youtube/resolve", "/image/abc", "/video/abc", "/anything")) {
            assertEquals(404, status("GET", path), path)
            assertEquals(404, status("POST", path, "Authorization: Bearer $token"), path)
        }
        assertEquals(true, EmbeddedBridge.isRunning(), "/stop did not stop it")
    }
}
