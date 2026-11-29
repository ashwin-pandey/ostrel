package mextensionserver

import com.fasterxml.jackson.databind.JsonNode
import mextensionserver.controller.JsonResponses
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
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * Settings (an extension's preference screen) against real extension APKs, through the loopback socket with the real
 * loader (J3.11). Needs OSTREL_TEST_APK_DIR=<folder with the extension .apk files>; without it every test returns at once.
 */
class RealExtensionSettingsTest {
    private val dir: File? = System.getenv("OSTREL_TEST_APK_DIR")?.let(::File)?.takeIf { it.isDirectory }
    private val token = "fedcba9876543210".repeat(4)
    private val appDir = Files.createTempDirectory("real-settings-test")
    private val ioDir = appDir.resolve("jvm-io").also { Files.createDirectories(it) }
    private val frames = LinkedBlockingQueue<String>()
    private lateinit var ws: WebSocket
    private var nextId = 0

    /** Every address the extension asked the host to fetch. */
    private val requested = mutableListOf<String>()

    @BeforeTest
    fun start() {
        if (dir == null) return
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
    }

    @AfterTest
    fun stop() {
        if (dir == null) return
        EmbeddedBridge.stop()
        runCatching { appDir.toFile().deleteRecursively() }
    }

    private fun send(json: String) = ws.sendText(json, true).get(5, TimeUnit.SECONDS)

    private fun next(seconds: Long = 120): JsonNode =
        JsonResponses.mapper.readTree(assertNotNull(frames.poll(seconds, TimeUnit.SECONDS), "no frame within $seconds s"))

    /** Sends a request and waits for its result; a `net.request` that arrives meanwhile is recorded and refused (nothing real is fetched). */
    private fun result(
        id: String,
        frame: String,
    ): JsonNode {
        send(frame)
        while (true) {
            val f = next()
            when (f["t"].asText()) {
                "net.request" -> {
                    requested += f["url"].asText()
                    send("""{"v":1,"t":"net.err","id":"${f["id"].asText()}","code":"network","message":"not a real network"}""")
                }
                "rpc.result" -> if (f["id"].asText() == id) return f
                else -> Unit // load.progress, status
            }
        }
    }

    private fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    /** Loads the APK whose file name contains [part]; returns (pkg, first source key). */
    private fun load(part: String): Pair<String, String> {
        val file = dir!!.listFiles { f -> f.name.endsWith(".apk") && f.name.contains(part) }!!.single()
        val bytes = file.readBytes()
        Files.write(ioDir.resolve(file.name), bytes)
        val pkg = "eu.kanade.tachiyomi.extension." + file.name.removePrefix("tachiyomi-").replace(Regex("-v[0-9].*$"), "")
        val id = "load${nextId++}"
        val r =
            result(
                id,
                """{"v":1,"t":"apk.load","id":"$id","pkg":"$pkg","file":"${file.name}","sha256":"${sha(bytes)}","timeoutMs":600000}""",
            )
        assertTrue(r["ok"].asBoolean(), r.toString())
        return pkg to r["value"]["sources"][0]["key"].asText()
    }

    private fun call(
        pkg: String,
        source: String,
        method: String,
        args: String = "[]",
    ): JsonNode {
        val id = "c${nextId++}"
        return result(id, """{"v":1,"t":"rpc.call","id":"$id","pkg":"$pkg","sourceKey":"$source","method":"$method","args":$args,"timeoutMs":60000}""")
    }

    private fun unload(pkg: String) {
        val id = "u${nextId++}"
        assertTrue(result(id, """{"v":1,"t":"apk.unload","id":"$id","pkg":"$pkg"}""")["ok"].asBoolean())
    }

    private fun hostOf(url: String) = URI(url).host

    private fun urlSetting(defs: JsonNode): JsonNode =
        defs.single { it["type"].asText() == "text" && Regex("url|address|server", RegexOption.IGNORE_CASE).containsMatchIn(it["key"].asText() + it["label"].asText()) }

    // ---- tachidesk (a client of a self-hosted server)

    @Test
    fun `tachidesk offers its settings, a changed server address reaches the next call and survives a reload`() {
        if (dir == null) return
        val (pkg, source) = load("all.tachidesk")

        val settings = call(pkg, source, "settings")
        assertTrue(settings["ok"].asBoolean(), settings.toString())
        val defs = settings["value"]
        assertTrue(defs.isArray && defs.size() > 0, "the screen has settings: $defs")
        for (d in defs) {
            assertTrue(d["label"].asText().isNotBlank(), "every setting has a label: $d")
            assertTrue(Regex("[A-Za-z0-9_.-]{1,64}").matches(d["key"].asText()), "the host only accepts plain keys: ${d["key"]}")
            assertTrue(d["label"].asText().length <= 200)
        }
        val urlDef = urlSetting(defs)
        val key = urlDef["key"].asText()

        val set = call(pkg, source, "setPreference", """["$key","http://nas.example.invalid:4567"]""")
        assertTrue(set["ok"].asBoolean(), set.toString())

        requested.clear()
        val popular = call(pkg, source, "getPopular", "[1]")
        assertTrue(requested.isNotEmpty(), "the call made a request: $popular")
        assertEquals("nas.example.invalid", hostOf(requested.first()), requested.toString())

        // the value is on disk, per source, and an unload and a new load reads it again
        val files = File(xyz.nulldev.ts.config.ApplicationRootDir, "settings").listFiles { f -> f.name.startsWith("source_") }.orEmpty()
        assertTrue(files.isNotEmpty(), "the preference file is kept under the data directory")
        unload(pkg)
        val (pkg2, source2) = load("all.tachidesk")
        val again = call(pkg2, source2, "settings")["value"]
        assertEquals("http://nas.example.invalid:4567", urlSetting(again)["default"].asText(), "the offered value is the saved one")
        requested.clear()
        call(pkg2, source2, "getPopular", "[1]")
        assertEquals("nas.example.invalid", hostOf(requested.first()))
    }

    @Test
    fun `a value that does not fit the setting is refused and nothing is changed`() {
        if (dir == null) return
        val (pkg, source) = load("all.tachidesk")
        val defs = call(pkg, source, "settings")["value"]
        val key = urlSetting(defs)["key"].asText()
        val bad = call(pkg, source, "setPreference", """["$key",true]""")
        assertEquals(false, bad["ok"].asBoolean())
        assertEquals("bad_request", bad["error"]["code"].asText())
        val unknown = call(pkg, source, "setPreference", """["no_such_setting","x"]""")
        assertEquals("bad_request", unknown["error"]["code"].asText())
    }

    // ---- komga

    @Test
    fun `komga settings, a changed address reaches the next call`() {
        if (dir == null) return
        val (pkg, source) = load("all.komga")
        val settings = call(pkg, source, "settings")
        assertTrue(settings["ok"].asBoolean(), settings.toString())
        val urlDef = urlSetting(settings["value"])
        val set = call(pkg, source, "setPreference", """["${urlDef["key"].asText()}","http://komga.example.invalid:25600"]""")
        assertTrue(set["ok"].asBoolean(), set.toString())
        requested.clear()
        val popular = call(pkg, source, "getPopular", "[1]")
        assertTrue(requested.isNotEmpty(), "the call made a request: $popular")
        assertEquals("komga.example.invalid", hostOf(requested.first()), requested.toString())
    }

    @Test
    fun `a secret setting is used by the extension but never written to a file`() {
        if (dir == null) return
        val (pkg, source) = load("all.komga")
        val defs = call(pkg, source, "settings")["value"]
        val secret = defs.first { it["type"].asText() == "text" && it["secret"]?.asBoolean() == true }
        val value = "s3cret-value-9f2a"
        val set = call(pkg, source, "setPreference", """["${secret["key"].asText()}","$value"]""")
        assertTrue(set["ok"].asBoolean(), set.toString())
        // the extension still reads it (the host pushes it again after every launch)
        assertEquals(value, call(pkg, source, "settings")["value"].first { it["key"] == secret["key"] }["default"].asText())
        // but no file the jar keeps holds it: the preference files, the converted-jar cache, the private and shared folders
        val roots = listOf(File(xyz.nulldev.ts.config.ApplicationRootDir), appDir.toFile())
        val leaks = roots.flatMap { r -> r.walkTopDown().filter { it.isFile && it.length() < 50_000_000 && String(it.readBytes(), Charsets.ISO_8859_1).contains(value) }.toList() }
        assertTrue(leaks.isEmpty(), "the secret is in: $leaks")
    }

    @Test
    fun `a password or key setting is marked secret`() {
        if (dir == null) return
        val (pkg, source) = load("all.komga")
        val defs = call(pkg, source, "settings")["value"]
        val password = defs.filter { it["type"].asText() == "text" && Regex("pass|api key|token", RegexOption.IGNORE_CASE).containsMatchIn(it["key"].asText() + it["label"].asText()) }
        assertTrue(password.isNotEmpty(), "komga has a password or key setting: $defs")
        assertTrue(password.all { it["secret"]?.asBoolean() == true }, "marked secret: $password")
    }
}
