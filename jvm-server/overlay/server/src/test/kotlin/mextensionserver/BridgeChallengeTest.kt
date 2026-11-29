package mextensionserver

import com.fasterxml.jackson.databind.JsonNode
import mextensionserver.controller.BridgeServices
import mextensionserver.controller.ExtensionHost
import mextensionserver.controller.JsonResponses
import mextensionserver.controller.RpcMapping
import mextensionserver.net.LoopbackNet
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.net.URI
import java.net.http.HttpClient
import java.net.http.WebSocket
import java.nio.file.Files
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.io.path.deleteRecursively
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** A bot-protection challenge is handed to the host's web view and the request is retried (J7, jar side), against a fake host. */
class BridgeChallengeTest {
    private val token = "0123456789abcdef".repeat(4)
    private val appDir = Files.createTempDirectory("bridge-challenge-test")
    private val ioDir = appDir.resolve("jvm-io").also { Files.createDirectories(it) }
    private lateinit var ws: WebSocket
    private val frames = LinkedBlockingQueue<String>()
    private val solvedUa = ConcurrentHashMap<String, String>()

    /** The extension: its client is the loopback client with the challenge interceptor, as `cloudflareClient` is built. */
    private inner class Fetching : ExtensionHost {
        @Volatile
        var action: (OkHttpClient) -> String = { c -> get(c, "https://site.example.invalid/p", "ExtensionUA/1") }

        override fun load(
            pkg: String,
            apk: ByteArray,
        ): JsonNode = JsonResponses.mapper.readTree("""{"name":"X","versionName":"1","versionCode":1,"sources":[]}""")

        override fun unload(pkg: String) {}

        override fun inspect(file: File): JsonNode =
            JsonResponses.mapper.readTree(
                """{"pkg":"com.example.ext","versionCode":1,"libVersion":15,"signerSha256":"${"cd".repeat(32)}","androidPermissions":[],"sources":[]}""",
            )

        override fun call(
            pkg: String,
            sourceKey: String?,
            call: RpcMapping.Call,
        ): JsonNode {
            // the client an extension gets by default: HttpSource.client is network.client
            val network = eu.kanade.tachiyomi.network.NetworkHelper(eu.kanade.tachiyomi.App())
            val result = action(network.client)
            network.takeIf { it.hasSolvedClearance("site.example.invalid") }?.let { solvedUa["site.example.invalid"] = it.userAgentFor("https://site.example.invalid/".toHttpUrl()) }
            return JsonResponses.mapper.nodeFactory.textNode(result)
        }
    }

    private fun get(
        c: OkHttpClient,
        url: String,
        ua: String?,
    ): String {
        val b = Request.Builder().url(url)
        if (ua != null) b.header("User-Agent", ua)
        return c.newCall(b.build()).execute().use { "${it.code}:${it.body.string()}" }
    }

    private val host = Fetching()

    @BeforeTest
    fun start() {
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
        send("""{"v":1,"t":"hello","id":"h","host":"test","caps":["net"],"userAgent":"HostUA/1"}""")
        assertEquals("ready", next()["t"].asText())
        val apk = "apk".toByteArray()
        Files.write(ioDir.resolve("a.apk"), apk)
        send(
            """{"v":1,"t":"apk.load","id":"l","pkg":"com.example.ext","file":"a.apk","sha256":"${MessageDigest.getInstance("SHA-256").digest(apk).joinToString("") { "%02x".format(it) }}"}""",
        )
        assertTrue(next()["ok"].asBoolean())
    }

    @AfterTest
    fun stop() {
        EmbeddedBridge.stop()
        EmbeddedBridge.servicesFactory = null
        runCatching { appDir.deleteRecursively() }
    }

    private fun send(json: String) = ws.sendText(json, true).get(5, TimeUnit.SECONDS)

    private fun next(seconds: Long = 10): JsonNode =
        JsonResponses.mapper.readTree(assertNotNull(frames.poll(seconds, TimeUnit.SECONDS), "no frame within $seconds s"))

    private fun b64(s: String) = Base64.getEncoder().encodeToString(s.toByteArray())

    private fun call(
        id: String,
        timeoutMs: Long = 8000,
        sourceKey: String = "42",
    ) = send(
        """{"v":1,"t":"rpc.call","id":"$id","pkg":"com.example.ext","sourceKey":"$sourceKey","method":"getMangaUrl","args":[{"key":"/m","title":"T"}],"timeoutMs":$timeoutMs}""",
    )

    private fun respond(
        req: JsonNode,
        status: Int,
        headers: String,
        body: String,
    ) = send(
        """{"v":1,"t":"net.response","id":"${req["id"].asText()}","status":$status,"headers":$headers,"finalUrl":"${req["url"].asText()}","body":{"b64":"${b64(body)}"}}""",
    )

    private fun challenge(req: JsonNode) =
        respond(req, 403, """[["Server","cloudflare"],["cf-mitigated","challenge"]]""", "<html><title>Just a moment...</title></html>")

    private fun ua(req: JsonNode): String? = req["headers"].firstOrNull { it[0].asText().equals("User-Agent", true) }?.get(1)?.asText()

    private fun opened(
        open: JsonNode,
        viewId: String,
    ) = send("""{"v":1,"t":"web.opened","id":"${open["id"].asText()}","viewId":"$viewId"}""")

    private fun done(
        viewId: String,
        ok: Boolean,
        code: String? = null,
    ) = send("""{"v":1,"t":"web.done","id":"$viewId","viewId":"$viewId","ok":$ok${if (code != null) ""","code":"$code"""" else ""}}""")

    @Test
    fun `a challenge is solved in the host's web view and the same request is retried with the host's User-Agent`() {
        call("c1")
        val first = next()
        assertEquals("net.request", first["t"].asText())
        assertEquals("ExtensionUA/1", ua(first)) // an extension's own literal User-Agent goes out on the first try
        challenge(first)
        val open = next()
        assertEquals("web.open", open["t"].asText())
        assertEquals("c1", open["callId"].asText())
        assertEquals("42", open["sourceKey"].asText())
        assertEquals("https://site.example.invalid/p", open["url"].asText())
        assertEquals("HostUA/1", open["userAgent"].asText()) // the host's constant: a cookie is bound to the solver's User-Agent
        assertEquals(false, open["visible"].asBoolean())
        assertTrue(open["timeoutMs"].asLong() in 1..120_000)
        opened(open, "v1")
        done("v1", true)
        val retry = next()
        assertEquals("net.request", retry["t"].asText())
        assertEquals("https://site.example.invalid/p", retry["url"].asText())
        assertEquals("HostUA/1", ua(retry)) // the solver's User-Agent replaces the extension's: the clearance cookie only works with it
        respond(retry, 200, "[]", "the page")
        val r = next()
        assertEquals("rpc.result", r["t"].asText())
        assertEquals("200:the page", r["value"].asText())
        assertEquals("HostUA/1", solvedUa["site.example.invalid"], "later requests to the host keep the solver's User-Agent")
    }

    @Test
    fun `the time a solve takes is not taken from the call's own budget`() {
        call("c1", timeoutMs = 2000)
        challenge(next())
        val open = next()
        // the web view needs 3.5 s, longer than the call's whole budget
        assertTrue(open["timeoutMs"].asLong() >= 100_000, "a solve has its own cap, not the time left in the call: $open")
        opened(open, "v1")
        Thread.sleep(3500)
        done("v1", true)
        val retry = next()
        assertEquals("net.request", retry["t"].asText())
        respond(retry, 200, "[]", "the page")
        val r = next()
        assertEquals("rpc.result", r["t"].asText())
        assertEquals("200:the page", r["value"].asText(), r.toString())
    }

    @Test
    fun `after a solve the call's remaining budget still applies`() {
        call("c1", timeoutMs = 2000)
        challenge(next())
        val open = next()
        opened(open, "v1")
        Thread.sleep(2500)
        done("v1", true)
        next() // the retry request: never answered
        val r = next(10)
        assertEquals("timeout", r["error"]["code"].asText(), r.toString())
    }

    @Test
    fun `a solve the host reports as failed ends the call with code challenge and a plain message`() {
        call("c1")
        challenge(next())
        val open = next()
        opened(open, "v1")
        done("v1", false, "timeout")
        val r = next()
        assertEquals("challenge", r["error"]["code"].asText())
        assertEquals("the site asked for a browser check that could not be completed", r["error"]["message"].asText())
    }

    @Test
    fun `a host that refuses the web view (busy, blocked, unsupported) also ends with code challenge`() {
        call("c1")
        challenge(next())
        val open = next()
        send("""{"v":1,"t":"web.err","id":"${open["id"].asText()}","code":"unsupported","message":"no extension web view on this build"}""")
        assertEquals("challenge", next()["error"]["code"].asText())
    }

    @Test
    fun `a solve is closed when its call is cancelled`() {
        call("c1", timeoutMs = 60_000)
        challenge(next())
        val open = next()
        opened(open, "v9")
        // no web.done; the host user gives up
        send("""{"v":1,"t":"rpc.cancel","id":"x1","target":"c1"}""")
        val frames = listOf(next(5), next(5))
        val close = frames.first { it["t"].asText() == "web.close" }
        assertEquals("v9", close["viewId"].asText())
    }

    @Test
    fun `two requests to the same host share one solve`() {
        host.action = { c ->
            val out = arrayOfNulls<String>(2)
            val ctx = mextensionserver.net.CallContext.current()!!
            val t = (0..1).map { i -> thread { mextensionserver.net.CallContext.with(ctx) { out[i] = get(c, "https://site.example.invalid/p$i", null) } } }
            t.forEach { it.join() }
            out.joinToString("|")
        }
        call("c1")
        val first = listOf(next(), next())
        assertTrue(first.all { it["t"].asText() == "net.request" })
        first.forEach { challenge(it) }
        val open = next()
        assertEquals("web.open", open["t"].asText())
        opened(open, "v1")
        done("v1", true)
        val retries = listOf(next(), next())
        assertTrue(retries.all { it["t"].asText() == "net.request" }, retries.toString())
        retries.forEach { respond(it, 200, "[]", "ok-" + it["url"].asText().takeLast(2)) }
        val r = next()
        assertEquals("rpc.result", r["t"].asText())
        assertTrue(r["value"].asText().split("|").sorted() == listOf("200:ok-p0", "200:ok-p1"), r["value"].asText())
        assertTrue(frames.isEmpty(), "no second solve was started")
    }

    @Test
    fun `at most two solves per call, then the call fails`() {
        call("c1")
        challenge(next())
        var open = next()
        opened(open, "v1")
        done("v1", true)
        challenge(next()) // the retry is challenged again
        open = next()
        assertEquals("web.open", open["t"].asText())
        opened(open, "v2")
        done("v2", true)
        challenge(next()) // and again: no third solve
        assertEquals("challenge", next()["error"]["code"].asText())
    }

    @Test
    fun `a 403 that is not a challenge is returned to the extension as it is`() {
        call("c1")
        respond(next(), 403, """[["Server","cloudflare"]]""", "Forbidden for this client")
        assertEquals("403:Forbidden for this client", next()["value"].asText())
    }

    @Test
    fun `a 503 with the Cloudflare challenge page markers and no mitigation header is also a challenge`() {
        call("c1")
        respond(next(), 503, """[["Server","cloudflare"]]""", "<html><script src=\"/cdn-cgi/challenge-platform/h/b\"></script> Just a moment...</html>")
        assertEquals("web.open", next()["t"].asText())
    }
}
