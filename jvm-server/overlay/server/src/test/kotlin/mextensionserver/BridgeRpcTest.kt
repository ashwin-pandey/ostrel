package mextensionserver

import com.fasterxml.jackson.databind.JsonNode
import mextensionserver.controller.BridgeServices
import mextensionserver.controller.ExtensionHost
import mextensionserver.controller.JsonResponses
import mextensionserver.controller.PackageNotLoadedException
import mextensionserver.controller.RpcMapping
import java.net.URI
import java.net.http.HttpClient
import java.net.http.WebSocket
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.io.path.deleteRecursively
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** rpc.call, rpc.cancel, apk.load and apk.unload over the loopback socket (J3.2), against a fake extension host. */
class BridgeRpcTest {
    private val token = "0123456789abcdef".repeat(4)
    private val appDir = Files.createTempDirectory("bridge-rpc-test")
    private val ioDir = appDir.resolve("jvm-io").also { Files.createDirectories(it) }
    private val fake = FakeHost()
    private lateinit var client: Client

    private class FakeHost : ExtensionHost {
        val loaded = ConcurrentHashMap<String, ByteArray>()

        @Volatile
        var handler: (
            String?,
            RpcMapping.Call,
        ) -> JsonNode = { _, _ -> JsonResponses.mapper.readTree("""{"mangas":[],"hasNextPage":false}""") }

        /** Runs inside load, before the package counts as loaded: a test makes it block. */
        @Volatile
        var onLoad: (String) -> Unit = {}

        override fun load(
            pkg: String,
            apk: ByteArray,
        ): JsonNode {
            onLoad(pkg)
            loaded[pkg] = apk
            return JsonResponses.mapper.readTree(
                """{"name":"X","versionName":"1.0","versionCode":1,"sources":[{"key":"1","name":"S","lang":"en","homeUrl":"https://s.example.invalid"}]}""",
            )
        }

        override fun unload(pkg: String) {
            loaded.remove(pkg)
        }

        @Volatile
        var inspector: (
            java.io.File,
        ) -> JsonNode = {
            JsonResponses.mapper.readTree(
                """{"pkg":"com.example.ext","versionCode":7,"libVersion":15,"signerSha256":"${"ab".repeat(
                    32,
                )}","androidPermissions":["android.permission.INTERNET"],"sources":[]}""",
            )
        }

        override fun inspect(file: java.io.File): JsonNode = inspector(file)

        override fun call(
            pkg: String,
            sourceKey: String?,
            call: RpcMapping.Call,
        ): JsonNode {
            if (!loaded.containsKey(pkg)) throw PackageNotLoadedException(pkg)
            return handler(sourceKey, call)
        }
    }

    private class Client {
        val frames = LinkedBlockingQueue<String>()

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
                            ): CompletionStage<*>? = CompletableFuture.completedFuture(null)
                        },
                    ).get(5, TimeUnit.SECONDS)
            ws.request(1)
            return this
        }

        fun send(json: String) = ws.sendText(json, true).get(5, TimeUnit.SECONDS)

        fun next(seconds: Long = 10): JsonNode =
            JsonResponses.mapper.readTree(assertNotNull(frames.poll(seconds, TimeUnit.SECONDS), "no frame within $seconds s"))
    }

    @BeforeTest
    fun start() {
        EmbeddedBridge.servicesFactory = { dir -> BridgeServices(fake, dir.resolve("jvm-io").toFile(), maxCalls = 2, maxAbandoned = 1) }
        val port = EmbeddedBridge.start(0, appDir.toString(), token)
        client = Client().open(port, token)
        client.send("""{"v":1,"t":"hello","id":"h","host":"test","caps":["net"]}""")
        assertEquals("ready", client.next()["t"].asText())
    }

    @AfterTest
    fun stop() {
        EmbeddedBridge.stop()
        EmbeddedBridge.servicesFactory = null
        runCatching { appDir.deleteRecursively() } // cleanup only: a background thread may still be writing
    }

    private fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun load(pkg: String = "com.example.ext") {
        val apk = "apk bytes".toByteArray()
        Files.write(ioDir.resolve("a.apk"), apk)
        client.send("""{"v":1,"t":"apk.load","id":"l1","pkg":"$pkg","file":"a.apk","sha256":"${sha(apk)}"}""")
        assertTrue(client.next()["ok"].asBoolean())
    }

    private fun call(
        id: String,
        method: String,
        args: String,
        timeoutMs: Long = 5000,
        pkg: String = "com.example.ext",
    ) = client.send("""{"v":1,"t":"rpc.call","id":"$id","pkg":"$pkg","method":"$method","args":$args,"timeoutMs":$timeoutMs}""")

    private fun error(frame: JsonNode) = frame["error"]["code"].asText()

    // ---- apk.load / apk.unload

    @Test
    fun `apk load reads the file from the io folder, checks the hash and answers with the sources`() {
        val apk = "apk bytes".toByteArray()
        Files.write(ioDir.resolve("a.apk"), apk)
        client.send("""{"v":1,"t":"apk.load","id":"l1","pkg":"com.example.ext","file":"a.apk","sha256":"${sha(apk)}"}""")
        val r = client.next()
        assertEquals("rpc.result", r["t"].asText())
        assertEquals("l1", r["id"].asText())
        assertTrue(r["ok"].asBoolean(), r.toString())
        assertEquals("1", r["value"]["sources"][0]["key"].asText())
        assertTrue(fake.loaded.containsKey("com.example.ext"))
        // the same verified facts apk.inspect gives, so the host never loads an APK it has not seen verified
        assertEquals("com.example.ext", r["value"]["pkg"].asText())
        assertEquals(7, r["value"]["versionCode"].asInt())
        assertEquals(15, r["value"]["libVersion"].asInt())
        assertEquals(64, r["value"]["signerSha256"].asText().length)
        assertEquals("android.permission.INTERNET", r["value"]["androidPermissions"][0].asText())
    }

    @Test
    fun `apk load refuses an APK that does not verify, and loads nothing`() {
        val apk = "apk bytes".toByteArray()
        Files.write(ioDir.resolve("a.apk"), apk)
        fake.inspector = { throw mextensionserver.controller.ApkInspector.Rejected("unsigned file: classes.dex") }
        client.send("""{"v":1,"t":"apk.load","id":"l1","pkg":"com.example.ext","file":"a.apk","sha256":"${sha(apk)}"}""")
        val r = client.next()
        assertEquals("bad_request", error(r))
        assertTrue(r["error"]["message"].asText().contains("unsigned"))
        assertTrue(fake.loaded.isEmpty(), "an unverified APK is never loaded")
    }

    @Test
    fun `apk load refuses when the package inside is not the package asked for`() {
        val apk = "apk bytes".toByteArray()
        Files.write(ioDir.resolve("a.apk"), apk)
        client.send("""{"v":1,"t":"apk.load","id":"l1","pkg":"some.other.pkg","file":"a.apk","sha256":"${sha(apk)}"}""")
        val r = client.next()
        assertEquals("bad_request", error(r))
        assertTrue(r["error"]["message"].asText().contains("package"))
        assertTrue(fake.loaded.isEmpty())
    }

    @Test
    fun `apk load refuses a wrong hash, a missing file and a file name that leaves the folder`() {
        Files.write(ioDir.resolve("a.apk"), "x".toByteArray())
        client.send("""{"v":1,"t":"apk.load","id":"l1","pkg":"p.q","file":"a.apk","sha256":"${"0".repeat(64)}"}""")
        assertEquals("bad_request", error(client.next()))
        client.send("""{"v":1,"t":"apk.load","id":"l2","pkg":"p.q","file":"missing.apk","sha256":"${"0".repeat(64)}"}""")
        assertEquals("bad_request", error(client.next()))
        for ((i, name) in listOf("../a.apk", "/etc/passwd", "a/b.apk", "..", "").withIndex()) {
            client.send("""{"v":1,"t":"apk.load","id":"l9$i","pkg":"p.q","file":"$name","sha256":"${"0".repeat(64)}"}""")
            assertEquals("bad_request", error(client.next()), "file name '$name'")
        }
        assertTrue(fake.loaded.isEmpty())
    }

    @Test
    fun `apk unload forgets the package`() {
        load()
        client.send("""{"v":1,"t":"apk.unload","id":"u1","pkg":"com.example.ext"}""")
        assertTrue(client.next()["ok"].asBoolean())
        call("c1", "getPopular", "[1]")
        assertEquals("not_loaded", error(client.next()))
    }

    // ---- a load that never ends must not hold anything else up

    private fun loadFrame(
        id: String,
        pkg: String,
        extra: String = "",
    ): String {
        val apk = "apk bytes $pkg".toByteArray()
        Files.write(ioDir.resolve("$pkg.apk"), apk)
        // the inspected copy has a random name; the fake APK's bytes name the package it claims
        fake.inspector = { f ->
            JsonResponses.mapper.readTree(
                """{"pkg":"${f.readText().removePrefix("apk bytes ")}","versionCode":1,"libVersion":15,"signerSha256":"${"ab".repeat(
                    32,
                )}","androidPermissions":[],"sources":[]}""",
            )
        }
        return """{"v":1,"t":"apk.load","id":"$id","pkg":"$pkg","file":"$pkg.apk","sha256":"${sha(apk)}"$extra}"""
    }

    @Test
    fun `a load whose constructor blocks forever times out with the step named, and the next load still works`() {
        val stop = CountDownLatch(1)
        fake.onLoad = { pkg -> if (pkg == "com.example.stuck") while (stop.count > 0) Thread.onSpinWait() } // ignores interrupts
        try {
            client.send(loadFrame("stuck", "com.example.stuck", ",\"timeoutMs\":400"))
            // while it burns, the socket thread, ping and status keep answering
            client.send("""{"v":1,"t":"ping","id":"p1"}""")
            client.send("""{"v":1,"t":"status.get","id":"s1"}""")
            client.send(loadFrame("ok", "com.example.fine"))
            val seen = HashMap<String, JsonNode>()
            val deadline = System.nanoTime() + 5_000_000_000L
            while (seen.size < 4 && System.nanoTime() < deadline) {
                val f = client.next(5)
                seen[f["id"].asText()] = f
            }
            assertEquals("pong", seen["p1"]!!["t"].asText())
            assertEquals("status", seen["s1"]!!["t"].asText())
            assertTrue(seen["ok"]!!["ok"].asBoolean(), seen["ok"].toString())
            val stuck = seen["stuck"]!!
            assertEquals("timeout", error(stuck))
            val message = stuck["error"]["message"].asText()
            assertTrue(message.contains("converting the package"), message)
            assertTrue(message.contains("timed out"), message)
        } finally {
            stop.countDown()
        }
    }

    @Test
    fun `a load that blocks in an interruptible wait ends when its budget does, and frees its slot`() {
        fake.onLoad = { pkg -> if (pkg == "com.example.stuck") Thread.sleep(60_000) }
        client.send(loadFrame("stuck", "com.example.stuck", ",\"timeoutMs\":300"))
        assertEquals("timeout", error(client.next()))
        client.send("""{"v":1,"t":"status.get","id":"s1"}""")
        assertEquals(0, client.next()["activeCalls"].asInt())
        client.send(loadFrame("ok", "com.example.fine"))
        assertTrue(client.next()["ok"].asBoolean())
    }

    @Test
    fun `a slow load reports its step while it runs`() {
        System.setProperty("ostrel.progressIntervalMs", "100")
        try {
            val release = CountDownLatch(1)
            fake.onLoad = { release.await(10, TimeUnit.SECONDS) }
            client.send(loadFrame("slow", "com.example.slow"))
            val progress = client.next(5)
            assertEquals("load.progress", progress["t"].asText())
            assertEquals("slow", progress["id"].asText())
            assertEquals("converting", progress["step"].asText())
            assertTrue(progress["elapsedMs"].asLong() >= 0)
            release.countDown()
            var last = client.next(5)
            while (last["t"].asText() == "load.progress") last = client.next(5)
            assertTrue(last["ok"].asBoolean(), last.toString())
        } finally {
            System.clearProperty("ostrel.progressIntervalMs")
        }
    }

    @Test
    fun `apk load takes an optional budget, bounded`() {
        client.send(loadFrame("a", "com.example.ext", ",\"timeoutMs\":0"))
        assertEquals("bad_request", error(client.next()))
        client.send(loadFrame("b", "com.example.ext", ",\"timeoutMs\":600001"))
        assertEquals("bad_request", error(client.next()))
        client.send(loadFrame("c", "com.example.ext", ",\"timeoutMs\":600000"))
        assertTrue(client.next()["ok"].asBoolean())
    }

    // ---- apk.inspect: reads an APK without running any of its code

    @Test
    fun `apk inspect answers with what the host needs to decide trust`() {
        Files.write(ioDir.resolve("a.apk"), "x".toByteArray())
        client.send("""{"v":1,"t":"apk.inspect","id":"i1","file":"a.apk"}""")
        val r = client.next()
        assertEquals("rpc.result", r["t"].asText())
        assertEquals("i1", r["id"].asText())
        assertTrue(r["ok"].asBoolean(), r.toString())
        assertEquals("com.example.ext", r["value"]["pkg"].asText())
        assertEquals(64, r["value"]["signerSha256"].asText().length)
        assertTrue(fake.loaded.isEmpty(), "inspecting never loads the extension")
    }

    @Test
    fun `apk inspect refuses a bad file name, a missing file and an APK the inspector rejects`() {
        client.send("""{"v":1,"t":"apk.inspect","id":"i1","file":"../a.apk"}""")
        assertEquals("bad_request", error(client.next()))
        client.send("""{"v":1,"t":"apk.inspect","id":"i2","file":"missing.apk"}""")
        assertEquals("bad_request", error(client.next()))
        Files.write(ioDir.resolve("u.apk"), "x".toByteArray())
        fake.inspector = { throw mextensionserver.controller.ApkInspector.Rejected("unsigned: no signature") }
        client.send("""{"v":1,"t":"apk.inspect","id":"i3","file":"u.apk"}""")
        val r = client.next()
        assertEquals("bad_request", error(r))
        assertTrue(r["error"]["message"].asText().contains("unsigned"))
    }

    // ---- S-05: the bytes that are hashed, inspected and loaded are one copy, never re-read from the shared folder

    private val factsJson =
        """{"pkg":"com.example.ext","versionCode":7,"libVersion":15,"signerSha256":"${"ab".repeat(32)}","androidPermissions":[],"sources":[]}"""

    @Test
    fun `apk load inspects a private copy of the hashed bytes, and loads those bytes, even if the shared file is swapped meanwhile`() {
        val original = "original apk bytes".toByteArray()
        Files.write(ioDir.resolve("a.apk"), original)
        var inspected: java.io.File? = null
        var seen: ByteArray? = null
        fake.inspector = { f ->
            inspected = f
            // the extension swaps the file in the shared folder while it is being inspected
            Files.write(ioDir.resolve("a.apk"), "hostile bytes".toByteArray())
            seen = f.readBytes()
            JsonResponses.mapper.readTree(factsJson)
        }
        client.send("""{"v":1,"t":"apk.load","id":"l1","pkg":"com.example.ext","file":"a.apk","sha256":"${sha(original)}"}""")
        val r = client.next()
        assertTrue(r["ok"].asBoolean(), r.toString())
        assertTrue(inspected!!.canonicalFile.parentFile != ioDir.toFile().canonicalFile, "the inspector is not given the shared-folder file")
        assertEquals(sha(original), sha(seen!!), "the inspector saw the bytes that were hashed")
        assertEquals(sha(original), sha(fake.loaded["com.example.ext"]!!), "the load got the bytes that were hashed")
        assertTrue(!inspected!!.exists(), "the private copy is removed afterwards")
    }

    @Test
    fun `a private copy that changes while it is inspected is refused and nothing is loaded`() {
        val apk = "apk bytes".toByteArray()
        Files.write(ioDir.resolve("a.apk"), apk)
        fake.inspector = { f ->
            f.writeBytes("tampered".toByteArray())
            JsonResponses.mapper.readTree(factsJson)
        }
        client.send("""{"v":1,"t":"apk.load","id":"l1","pkg":"com.example.ext","file":"a.apk","sha256":"${sha(apk)}"}""")
        val r = client.next()
        assertEquals("bad_request", error(r))
        assertTrue(fake.loaded.isEmpty())
    }

    @Test
    fun `apk inspect also reads the file once and inspects a private copy`() {
        val original = "original apk bytes".toByteArray()
        Files.write(ioDir.resolve("a.apk"), original)
        var inspected: java.io.File? = null
        var seen: ByteArray? = null
        fake.inspector = { f ->
            inspected = f
            Files.write(ioDir.resolve("a.apk"), "hostile bytes".toByteArray())
            seen = f.readBytes()
            JsonResponses.mapper.readTree(factsJson)
        }
        client.send("""{"v":1,"t":"apk.inspect","id":"i1","file":"a.apk"}""")
        assertTrue(client.next()["ok"].asBoolean())
        assertTrue(inspected!!.canonicalFile.parentFile != ioDir.toFile().canonicalFile)
        assertEquals(sha(original), sha(seen!!))
    }

    @Test
    fun `an answer too big for one frame fails only its own call, and the socket stays open (R-01)`() {
        load()
        fake.handler = { _, _ ->
            val mangas = JsonResponses.mapper.createArrayNode()
            repeat(500) { i -> mangas.addObject().put("url", "/m/$i").put("title", "T$i").put("description", "d".repeat(10_000)) }
            JsonResponses.mapper.createObjectNode().apply {
                set<JsonNode>("mangas", mangas)
                put("hasNextPage", false)
            }
        }
        call("big", "getPopular", "[1]")
        val r = client.next()
        assertEquals("too_large", error(r), r.toString())
        client.send("""{"v":1,"t":"ping","id":"p1"}""")
        assertEquals("pong", client.next()["t"].asText())
    }

    // ---- rpc.call

    @Test
    fun `a call is translated, run and its answer converted back`() {
        load()
        fake.handler = { _, c ->
            assertEquals("getPopularManga", c.extensionMethod)
            assertEquals(2, c.page)
            JsonResponses.mapper.readTree("""{"mangas":[{"url":"/m/1","title":"One","status":2}],"hasNextPage":true}""")
        }
        call("c1", "getPopular", "[2]")
        val r = client.next()
        assertEquals("rpc.result", r["t"].asText())
        assertEquals("c1", r["id"].asText())
        assertTrue(r["ok"].asBoolean(), r.toString())
        assertEquals("completed", r["value"]["items"][0]["status"].asText())
        assertTrue(r["value"]["hasNext"].asBoolean())
    }

    @Test
    fun `the source key reaches the host`() {
        load()
        var seen: String? = null
        fake.handler = { key, _ ->
            seen = key
            JsonResponses.mapper.readTree("""{"mangas":[],"hasNextPage":false}""")
        }
        client.send(
            """{"v":1,"t":"rpc.call","id":"c1","pkg":"com.example.ext","sourceKey":"42","method":"getPopular","args":[1],"timeoutMs":5000}""",
        )
        assertTrue(client.next()["ok"].asBoolean())
        assertEquals("42", seen)
    }

    @Test
    fun `fetchImage reaches the host with its address and headers and its answer passes through`() {
        load()
        var seen: RpcMapping.Call? = null
        fake.handler = { _, c ->
            seen = c
            JsonResponses.mapper.readTree("""{"file":"img-9.bin","mime":"image/webp"}""")
        }
        call("c1", "fetchImage", """[{"url":"https://img.example.invalid/p.webp","headers":{"Referer":"https://a.example.invalid/"}}]""")
        val r = client.next()
        assertTrue(r["ok"].asBoolean(), r.toString())
        assertEquals("img-9.bin", r["value"]["file"].asText())
        assertEquals("https://img.example.invalid/p.webp", seen!!.imageUrl)
    }

    @Test
    fun `a host that cannot fetch images answers unsupported so the caller can fall back`() {
        load()
        fake.handler = { _, _ -> throw RpcMapping.UnsupportedMethod("this source has no image client") }
        call("c1", "fetchImage", """[{"url":"https://img.example.invalid/p.webp"}]""")
        assertEquals("unsupported", error(client.next()))
    }

    @Test
    fun `getFilters is answered without running the extension`() {
        load()
        fake.handler = { _, _ -> error("must not be called") }
        call("c1", "getFilters", "[]")
        val r = client.next()
        assertTrue(r["ok"].asBoolean())
        assertEquals(0, r["value"].size())
    }

    @Test
    fun `an unknown package, an unsupported method and bad arguments get their own codes`() {
        load()
        call("c1", "getPopular", "[1]", pkg = "other.pkg")
        assertEquals("not_loaded", error(client.next()))
        call("c2", "getImageUrl", "[{}]")
        assertEquals("unsupported", error(client.next()))
        call("c3", "getPopular", "[\"x\"]")
        assertEquals("bad_request", error(client.next()))
        client.send("""{"v":1,"t":"rpc.call","id":"c4","pkg":"com.example.ext","method":"getPopular","args":[1]}""") // no timeoutMs
        assertEquals("bad_request", error(client.next()))
        call("c5", "getPopular", "[1]", timeoutMs = 120_001)
        assertEquals("bad_request", error(client.next()))
        call("c6", "getPopular", "[1]", timeoutMs = 0)
        assertEquals("bad_request", error(client.next()))
    }

    @Test
    fun `a call that outlives its timeout answers timeout and is interrupted`() {
        load()
        val interrupted = CountDownLatch(1)
        fake.handler = { _, _ ->
            try {
                Thread.sleep(10_000)
            } catch (_: InterruptedException) {
                interrupted.countDown()
            }
            JsonResponses.mapper.readTree("{}")
        }
        val t0 = System.nanoTime()
        call("c1", "getPopular", "[1]", timeoutMs = 200)
        assertEquals("timeout", error(client.next()))
        val ms = (System.nanoTime() - t0) / 1_000_000
        assertTrue(ms in 150..3000, "took $ms ms")
        assertTrue(interrupted.await(2, TimeUnit.SECONDS))
    }

    @Test
    fun `a call that ignores the interrupt is abandoned, then calls are refused as overloaded and not busy`() {
        load()
        val release = CountDownLatch(1)
        fake.handler = { _, _ ->
            while (release.count > 0) {
                try {
                    release.await()
                } catch (_: InterruptedException) {
                }
            }
            JsonResponses.mapper.readTree("{}")
        }
        call("c1", "getPopular", "[1]", timeoutMs = 100)
        assertEquals("timeout", error(client.next()))
        call("c2", "getPopular", "[1]")
        assertEquals("overloaded", error(client.next()))
        release.countDown()
    }

    @Test
    fun `more simultaneous calls than the limit are busy`() {
        load()
        val hold = CountDownLatch(1)
        fake.handler = { _, _ ->
            hold.await()
            JsonResponses.mapper.readTree("""{"mangas":[],"hasNextPage":false}""")
        }
        call("c1", "getPopular", "[1]")
        call("c2", "getPopular", "[1]")
        Thread.sleep(300)
        call("c3", "getPopular", "[1]")
        val busy = client.next()
        assertEquals("c3", busy["id"].asText())
        assertEquals("busy", error(busy))
        hold.countDown()
        assertEquals(setOf("c1", "c2"), setOf(client.next()["id"].asText(), client.next()["id"].asText()))
    }

    @Test
    fun `rpc cancel ends the call as aborted`() {
        load()
        fake.handler = { _, _ ->
            Thread.sleep(10_000)
            JsonResponses.mapper.readTree("{}")
        }
        call("c1", "getPopular", "[1]", timeoutMs = 60_000)
        Thread.sleep(300)
        client.send("""{"v":1,"t":"rpc.cancel","id":"x1","target":"c1"}""")
        val r = client.next()
        assertEquals("c1", r["id"].asText())
        assertEquals("aborted", error(r))
    }

    @Test
    fun `a null assertion inside the extension is an unexpected page and other failures keep their message cut to 512`() {
        load()
        fake.handler =
            { _, _ ->
                throw NullPointerException("x").also {
                    it.stackTrace =
                        arrayOf(StackTraceElement("example.ext.source.Generated", "b", null, -1))
                }
            }
        call("c1", "getPopular", "[1]")
        val r = client.next()
        assertEquals("unexpected_page", error(r))
        assertTrue(r["error"]["message"].asText().startsWith("unexpected page"))
        fake.handler = { _, _ -> throw IllegalStateException("e".repeat(2000)) }
        call("c2", "getPopular", "[1]")
        val r2 = client.next()
        assertEquals("source_error", error(r2))
        assertEquals(512, r2["error"]["message"].asText().length)
    }

    @Test
    fun `an answer of the wrong shape is a source error`() {
        load()
        fake.handler = { _, _ -> JsonResponses.mapper.readTree("""{"nope":1}""") }
        call("c1", "getPopular", "[1]")
        assertEquals("source_error", error(client.next()))
    }

    @Test
    fun `status counts running calls and ping is answered while a call is stuck`() {
        load()
        val hold = CountDownLatch(1)
        fake.handler = { _, _ ->
            hold.await()
            JsonResponses.mapper.readTree("""{"mangas":[],"hasNextPage":false}""")
        }
        call("c1", "getPopular", "[1]")
        Thread.sleep(300)
        client.send("""{"v":1,"t":"ping","id":"p1"}""")
        assertEquals("pong", client.next()["t"].asText())
        client.send("""{"v":1,"t":"status.get","id":"s1"}""")
        assertEquals(1, client.next()["activeCalls"].asInt())
        hold.countDown()
        assertEquals("c1", client.next()["id"].asText())
    }

    @Test
    fun `a malformed rpc frame is a bad request, not a closed socket`() {
        load()
        client.send("""{"v":1,"t":"rpc.call","id":"c1","method":"getPopular","args":[1],"timeoutMs":1000}""") // no pkg
        assertEquals("bad_request", error(client.next()))
        client.send("""{"v":1,"t":"rpc.call","id":"c2","pkg":"com.example.ext","method":"getPopular","args":"nope","timeoutMs":1000}""")
        assertEquals("bad_request", error(client.next()))
        client.send("""{"v":1,"t":"ping","id":"p1"}""")
        assertEquals("pong", client.next()["t"].asText())
    }
}
