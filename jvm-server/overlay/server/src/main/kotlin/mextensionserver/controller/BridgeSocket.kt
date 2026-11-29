package mextensionserver.controller

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.JsonNodeFactory
import com.fasterxml.jackson.databind.node.ObjectNode
import fi.iki.elonen.NanoHTTPD
import fi.iki.elonen.NanoWSD
import io.github.oshai.kotlinlogging.KotlinLogging
import mextensionserver.BuildConfig
import mextensionserver.net.CallContext
import mextensionserver.net.LoopbackNet
import mextensionserver.net.NetException
import mextensionserver.net.NetReply
import mextensionserver.net.NetRequest
import mextensionserver.net.ChallengeSolver
import mextensionserver.net.NetTransport
import mextensionserver.net.SolveOutcome
import mextensionserver.net.WebTransport
import ostrel.jvmserver.calls.CallRunner
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.CancellationException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicLong

/**
 * The jar side of the loopback protocol (J3.2). Frames are single UTF-8 JSON objects of at most 1 MiB; the first
 * frame must be `hello`. Socket reads and writes run on the server's connection thread, never on a call thread.
 */
internal class BridgeSocket(
    handshake: NanoHTTPD.IHTTPSession,
    private val services: BridgeServices,
) : NanoWSD.WebSocket(handshake),
    NetTransport,
    WebTransport {
    private var ready = false

    /** Ids of requests that are still being worked on; a request reusing one is refused. */
    private val inFlight = ConcurrentHashMap.newKeySet<String>()

    /** Requests the extension made that the host has not answered yet, by request id. */
    private val pending = ConcurrentHashMap<String, CompletableFuture<JsonNode>>()
    private val netCounter = AtomicLong()

    /** The answer of each web view the jar opened, by view id. */
    private val views = ConcurrentHashMap<String, CompletableFuture<JsonNode>>()
    private val perCall = ConcurrentHashMap<String, java.util.concurrent.Semaphore>()

    override fun onOpen() {
        services.ioDir.mkdirs()
        LoopbackNet.ioDir = services.ioDir
        LoopbackNet.transport = this
        LoopbackNet.web = this
    }

    override fun onClose(
        code: NanoWSD.WebSocketFrame.CloseCode?,
        reason: String?,
        initiatedByRemote: Boolean,
    ) {
        logger.info { "loopback socket closed" }
        statusTask?.cancel(false)
        if (LoopbackNet.transport === this) LoopbackNet.transport = null
        if (LoopbackNet.web === this) LoopbackNet.web = null
        val gone =
            JsonResponses.mapper
                .createObjectNode()
                .put(
                    "t",
                    "net.err",
                ).put("code", "network")
                .put("message", "the host connection closed")
        pending.values.forEach { it.complete(gone) }
    }

    // ---- NetTransport: the extension's requests, as frames

    override fun send(
        req: NetRequest,
        timeoutMs: Long,
        cancelled: () -> Boolean,
    ): NetReply {
        // The call and package named in the frame come from a context the jar registered, not from the request's say-so.
        if (!CallContext.isRegistered(req.ctx)) throw NetException("aborted", "the request does not belong to a running call")
        // The host closes the whole channel on a frame over 1 MiB: keep every request far below that, whatever built it.
        val size =
            req.url.length + req.headers.sumOf { it.first.length + it.second.length + 8 } + (req.body?.let { (it.size / 3 + 1) * 4 } ?: 0) + 512
        if (size > MAX_NET_FRAME) throw NetException("too_large", "the request is too large")
        val id = "n${netCounter.incrementAndGet()}"
        val limit = perCall.computeIfAbsent(req.callId) { java.util.concurrent.Semaphore(MAX_NET_PER_CALL) }
        // At most 8 requests of one call are in flight; the others wait for a free place.
        val waitUntil = System.nanoTime() + timeoutMs * 1_000_000
        while (!limit.tryAcquire(100, TimeUnit.MILLISECONDS)) {
            if (cancelled()) throw NetException("aborted", "the call was cancelled")
            if (System.nanoTime() > waitUntil) throw NetException("timeout", "too many requests at once for this call")
        }
        val future = CompletableFuture<JsonNode>()
        pending[id] = future
        try {
            reply("net.request", id) {
                put("callId", req.ctx.callId)
                put("pkg", req.ctx.pkg)
                put("method", req.method)
                put("url", req.url)
                putArray("headers").apply { req.headers.forEach { (n, v) -> addArray().add(n).add(v) } }
                when {
                    req.bodyFile != null -> putObject("body").put("file", req.bodyFile.name)
                    req.body != null -> putObject("body").put("b64", Base64.getEncoder().encodeToString(req.body))
                }
                put("timeoutMs", timeoutMs)
                put("redirect", "manual")
            }
            val deadline = System.nanoTime() + (timeoutMs + NET_GRACE_MS) * 1_000_000
            while (true) {
                val frame =
                    try {
                        future.get(100, TimeUnit.MILLISECONDS)
                    } catch (_: java.util.concurrent.TimeoutException) {
                        if (cancelled() || System.nanoTime() > deadline) {
                            abort(id)
                            throw NetException(if (cancelled()) "aborted" else "timeout", "no answer from the host")
                        }
                        continue
                    } catch (_: InterruptedException) {
                        // the call was cancelled or timed out: stop the host's work too
                        abort(id)
                        throw NetException("aborted", "the call was interrupted")
                    }
                return toReply(frame)
            }
        } finally {
            pending.remove(id)
            limit.release()
        }
    }

    // ---- WebTransport: a bot-protection challenge solved in the host's web view

    override fun holdClock(
        callId: String,
        hold: Boolean,
    ) {
        if (hold) {
            services.runner.pause(callId)
            CallContext.ctxOf(callId)?.pauseClock()
        } else {
            CallContext.ctxOf(callId)?.resumeClock()
            services.runner.resume(callId)
        }
    }

    override fun solve(
        callId: String,
        sourceKey: String?,
        pkg: String,
        url: String,
        userAgent: String,
        timeoutMs: Long,
    ): SolveOutcome {
        val id = "w${netCounter.incrementAndGet()}"
        val opened = CompletableFuture<JsonNode>()
        pending[id] = opened
        var viewId: String? = null
        try {
            reply("web.open", id) {
                put("callId", callId)
                put("pkg", pkg)
                if (sourceKey != null) put("sourceKey", sourceKey)
                put("url", url)
                put("userAgent", userAgent)
                put("visible", false)
                put("timeoutMs", timeoutMs)
            }
            val deadline = System.nanoTime() + (timeoutMs + NET_GRACE_MS) * 1_000_000
            val answer = await(opened, deadline) ?: return SolveOutcome(false, "timeout")
            if (answer.path("t").asText() == "web.err") return SolveOutcome(false, answer.path("code").asText("internal"))
            viewId = answer.path("viewId").asText("").takeIf { it.isNotEmpty() } ?: return SolveOutcome(false, "internal")
            val done = await(views.computeIfAbsent(viewId) { CompletableFuture() }, deadline)
            if (done == null) {
                closeView(viewId)
                return SolveOutcome(false, "timeout")
            }
            return if (done.path("ok").asBoolean(false)) SolveOutcome(true) else SolveOutcome(false, done.path("code").asText("internal"))
        } catch (e: InterruptedException) {
            // the call was cancelled or ran out of time: the view is not wanted any more
            viewId?.let(::closeView)
            throw e
        } finally {
            pending.remove(id)
            viewId?.let { views.remove(it) }
        }
    }

    private fun await(
        future: CompletableFuture<JsonNode>,
        deadlineNanos: Long,
    ): JsonNode? {
        while (System.nanoTime() < deadlineNanos) {
            try {
                return future.get(100, TimeUnit.MILLISECONDS)
            } catch (_: java.util.concurrent.TimeoutException) {
                continue
            }
        }
        return null
    }

    private fun closeView(viewId: String) = reply("web.close", "x${netCounter.incrementAndGet()}") { put("viewId", viewId) }

    private fun abort(requestId: String) = reply("net.abort", "a${netCounter.incrementAndGet()}") { put("target", requestId) }

    private fun toReply(frame: JsonNode): NetReply {
        if (frame.path("t").asText() ==
            "net.err"
        ) {
            throw NetException(frame.path("code").asText("network"), frame.path("message").asText(""))
        }
        val headers = frame.path("headers").mapNotNull { h -> if (h.isArray && h.size() == 2) h[0].asText() to h[1].asText() else null }
        val body = frame.path("body")
        var bytes: ByteArray? = null
        var file: File? = null
        if (body.isObject) {
            when {
                body.has("b64") -> bytes = Base64.getDecoder().decode(body.path("b64").asText())
                body.has("file") -> file = ioFile(body.path("file").asText("")) ?: throw NetException("network", "bad body file name")
            }
        }
        return NetReply(frame.path("status").asInt(0), headers, frame.path("finalUrl").asText(""), bytes, file)
    }

    override fun onPong(pong: NanoWSD.WebSocketFrame?) {}

    override fun onException(exception: IOException?) {
        logger.warn { "loopback socket error: ${exception?.javaClass?.simpleName}" }
    }

    override fun onMessage(message: NanoWSD.WebSocketFrame) {
        if (message.opCode != NanoWSD.WebSocketFrame.OpCode.Text) return fail(CODE_PROTOCOL, "text frames only")
        val text = message.textPayload
        if (message.binaryPayload.size > MAX_FRAME) return fail(CODE_TOO_LARGE, "frame too large")
        val frame =
            try {
                JsonResponses.mapper.readTree(text)
            } catch (_: Exception) {
                return fail(CODE_PROTOCOL, "not JSON")
            }
        if (frame == null || !frame.isObject) return fail(CODE_PROTOCOL, "not an object")
        val type = frame.path("t").asText("")
        val id = frame.path("id").asText("")
        if (type.isEmpty() || !ID_PATTERN.matches(id)) return fail(CODE_PROTOCOL, "bad frame")
        if (!ready) {
            if (type != "hello") return fail(CODE_PROTOCOL, "hello first")
            if (frame.path("v").asInt(-1) != VERSION) return fail(CODE_PROTOCOL, "unsupported version")
            if (frame.has("userAgent")) {
                val ua = frame.path("userAgent")
                if (!ua.isTextual || !UA_PATTERN.matches(ua.asText())) return fail(CODE_PROTOCOL, "bad userAgent")
                LoopbackNet.userAgent = ua.asText()
            }
            ready = true
            startStatusPush()
            return reply("ready", id) {
                put("server", "${BuildConfig.VERSION}-${BuildConfig.REVISION}")
                putArray("libs").apply { LIBS.forEach { add(it) } }
                put("maxCalls", services.maxCalls)
            }
        }
        if (frame.path("v").asInt(-1) != VERSION) return unsupported(id, "unsupported version")
        when (type) {
            "ping" -> reply("pong", id) {}
            "status.get" -> reply("status", id) { statusFields(this) }
            "shutdown" -> {
                reply("bye", id) {}
                try {
                    close(NanoWSD.WebSocketFrame.CloseCode.NormalClosure, "shutdown", false)
                } catch (_: IOException) {
                }
            }
            "net.response", "net.err", "web.err" -> pending[id]?.complete(frame)
            "web.opened" -> {
                // the solve may finish right after this frame: its waiter must find the place to look
                val viewId = frame.path("viewId").asText("")
                if (viewId.isNotEmpty() && pending.containsKey(id)) views.computeIfAbsent(viewId) { CompletableFuture() }
                pending[id]?.complete(frame)
            }
            "web.done" -> views[frame.path("viewId").asText("")]?.complete(frame)
            "rpc.call" -> rpcCall(frame, id)
            "rpc.cancel" -> services.runner.cancel(frame.path("target").asText("")) // the call itself answers `aborted`
            "apk.load" -> apkLoad(frame, id)
            "apk.unload" -> apkUnload(frame, id)
            "apk.inspect" -> apkInspect(frame, id)
            else -> unsupported(id, "unsupported type")
        }
    }

    // ---- requests that run extension code: never on the socket's thread

    private fun rpcCall(
        frame: JsonNode,
        id: String,
    ) {
        val pkg = frame.path("pkg").asText("")
        val method = frame.path("method").asText("")
        val args = frame.path("args")
        val timeout = frame.path("timeoutMs")
        if (!PKG_PATTERN.matches(pkg) || method.isEmpty()) return resultError(id, "bad_request", "pkg and method are required")
        if (!args.isArray) return resultError(id, "bad_request", "args must be an array")
        if (!timeout.isIntegralNumber ||
            timeout.asLong() !in 1..MAX_TIMEOUT_MS
        ) {
            return resultError(id, "bad_request", "timeoutMs must be 1 to $MAX_TIMEOUT_MS")
        }
        val sourceKey = frame.path("sourceKey").takeIf { it.isTextual }?.asText()
        val plan =
            try {
                RpcMapping.plan(method, args)
            } catch (e: RpcMapping.UnsupportedMethod) {
                return resultError(id, "unsupported", e.message ?: "unsupported")
            } catch (e: RpcMapping.BadArguments) {
                return resultError(id, "bad_request", e.message ?: "bad arguments")
            }
        if (plan is RpcMapping.Local) return resultOk(id, plan.value)
        plan as RpcMapping.Call
        runAsync(id, timeout.asLong(), sourceKey = sourceKey, pkg = pkg) { services.host.call(pkg, sourceKey, plan).let(plan.convert) }
    }

    private fun apkLoad(
        frame: JsonNode,
        id: String,
    ) {
        val pkg = frame.path("pkg").asText("")
        val name = frame.path("file").asText("")
        val sha = frame.path("sha256").asText("")
        if (!PKG_PATTERN.matches(pkg)) return resultError(id, "bad_request", "bad pkg")
        val file = ioFile(name) ?: return resultError(id, "bad_request", "bad file name")
        if (!file.isFile) return resultError(id, "bad_request", "no such file")
        if (file.length() > MAX_APK_BYTES) return resultError(id, "bad_request", "file too large")
        val budget = frame.path("timeoutMs")
        if (!budget.isMissingNode && (!budget.isIntegralNumber || budget.asLong() !in 1..MAX_LOAD_TIMEOUT_MS)) {
            return resultError(id, "bad_request", "timeoutMs must be 1 to $MAX_LOAD_TIMEOUT_MS")
        }
        val progress = LoadProgress()
        runAsync(id, if (budget.isMissingNode) DEFAULT_LOAD_TIMEOUT_MS else budget.asLong(), progress, pkg = pkg) {
            progress.move("reading")
            val bytes = Files.readAllBytes(file.toPath())
            if (bytes.size > MAX_APK_BYTES) throw BadRequest("file too large")
            val actual = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
            if (!actual.equals(sha, ignoreCase = true)) throw BadRequest("sha256 does not match the file")
            // Verify before anything is loaded: loading runs the extension's code. The checks run on a private copy of
            // these same bytes, and these same bytes are loaded: the shared file is never read again (S-05).
            progress.move("checking")
            val facts = ApkSnapshot.inspecting(bytes, services.privateDir) { services.host.inspect(it) }
            if (facts.path("pkg").asText() != pkg) throw BadRequest("the package inside the APK is not the package asked for")
            progress.move("converting")
            val loaded = services.host.load(pkg, bytes)
            val out = facts.deepCopy<com.fasterxml.jackson.databind.node.ObjectNode>()
            loaded.path("name").takeIf { it.isTextual }?.let { out.put("name", it.asText()) }
            loaded.path("versionName").takeIf { it.isTextual }?.let { out.put("versionName", it.asText()) }
            out.set<JsonNode>("sources", loaded.path("sources"))
            out
        }
    }

    private fun apkInspect(
        frame: JsonNode,
        id: String,
    ) {
        val file = ioFile(frame.path("file").asText("")) ?: return resultError(id, "bad_request", "bad file name")
        if (!file.isFile) return resultError(id, "bad_request", "no such file")
        if (file.length() > MAX_APK_BYTES) return resultError(id, "bad_request", "file too large")
        runAsync(id, MAX_TIMEOUT_MS) {
            val bytes = Files.readAllBytes(file.toPath())
            if (bytes.size > MAX_APK_BYTES) throw BadRequest("file too large")
            ApkSnapshot.inspecting(bytes, services.privateDir) { services.host.inspect(it) }
        }
    }

    private fun apkUnload(
        frame: JsonNode,
        id: String,
    ) {
        val pkg = frame.path("pkg").asText("")
        if (!PKG_PATTERN.matches(pkg)) return resultError(id, "bad_request", "bad pkg")
        services.host.unload(pkg)
        resultOk(id, JsonNodeFactory.instance.objectNode())
    }

    /** A file name in the shared folder, never a path; null if it would leave the folder. */
    private fun ioFile(name: String): File? {
        if (!FILE_PATTERN.matches(name) || name.all { it == '.' }) return null
        val root = services.ioDir.canonicalFile
        val file = File(root, name).canonicalFile
        return file.takeIf { it.parentFile == root }
    }

    private class BadRequest(
        message: String,
    ) : Exception(message)

    /** Runs [work] under the call runner and answers `rpc.result` when it ends, whichever way. */
    private fun runAsync(
        id: String,
        timeoutMs: Long,
        progress: LoadProgress? = null,
        sourceKey: String? = null,
        pkg: String = "",
        work: () -> JsonNode,
    ) {
        if (!inFlight.add(id)) return resultError(id, "bad_request", "id already in flight")
        val ctx = CallContext.Ctx(id, System.nanoTime() + timeoutMs * 1_000_000, sourceKey, pkg)
        try {
            services.pool.execute {
                CallContext.register(ctx)
                // A slow load tells the host where it is every 5 s, so the host can show a line instead of a blind wait.
                val progressEvery =
                    System.getProperty("ostrel.progressIntervalMs")?.toLongOrNull()?.coerceAtLeast(20) ?: PROGRESS_EVERY_MS
                val ticker =
                    progress?.let {
                        services.scheduler.scheduleWithFixedDelay(
                            {
                                runCatching {
                                    reply("load.progress", id) {
                                        put("step", if (it.name == "starting") "starting" else "converting")
                                        put("elapsedMs", it.elapsedMs())
                                    }
                                }
                            },
                            progressEvery,
                            progressEvery,
                            TimeUnit.MILLISECONDS,
                        )
                    }
                try {
                    resultOk(
                        id,
                        services.runner.run(id, timeoutMs) {
                            CallContext.with(ctx) { if (progress == null) work() else LoadProgress.with(progress, work) }
                        },
                    )
                } catch (e: TimeoutException) {
                    resultError(id, "timeout", progress?.timeoutMessage() ?: "the call timed out")
                } catch (e: Throwable) {
                    val (code, message) = describe(e)
                    resultError(id, code, message)
                } finally {
                    ticker?.cancel(false)
                    CallContext.unregister(id)
                    perCall.remove(id)
                    ChallengeSolver.finish(id)
                    inFlight.remove(id)
                }
            }
        } catch (e: Exception) {
            inFlight.remove(id)
            resultError(id, "internal", "could not start the call")
        }
    }

    private fun describe(e: Throwable): Pair<String, String> =
        when (e) {
            is CallRunner.BusyException -> "busy" to "too many calls at once"
            is CallRunner.OverloadedException -> "overloaded" to "too many timed-out calls are still running"
            is TimeoutException -> "timeout" to "the call timed out"
            is CancellationException -> "aborted" to "the call was cancelled"
            is BadRequest -> "bad_request" to (e.message ?: "bad request")
            is RpcMapping.BadArguments -> "bad_request" to (e.message ?: "bad arguments")
            is ApkInspector.Rejected -> "bad_request" to (e.message ?: "rejected")
            is PackageNotLoadedException -> "not_loaded" to (e.message ?: "not loaded")
            is RpcMapping.UnsupportedMethod -> "unsupported" to (e.message ?: "unsupported")
            is RpcMapping.BadResult -> "source_error" to (e.message ?: "unexpected answer")
            else -> ErrorKinds.classify(e).let { it.kind to it.message }
        }.let { (code, message) -> code to message.take(MAX_MESSAGE) }

    private fun resultOk(
        id: String,
        value: JsonNode,
    ) {
        // The host closes the whole channel on a frame over 1 MiB: an answer that big fails its own call instead.
        val size = runCatching { JsonResponses.mapper.writeValueAsBytes(value).size }.getOrDefault(Int.MAX_VALUE)
        if (size > BridgeResultLimit.MAX_RESULT_FRAME_BYTES) return resultError(id, "too_large", "the answer is too large to send")
        reply("rpc.result", id) {
            put("ok", true)
            set<JsonNode>("value", value)
        }
    }

    private fun resultError(
        id: String,
        code: String,
        message: String,
    ) = reply("rpc.result", id) {
        put("ok", false)
        putObject("error").apply {
            put("code", code)
            put("message", message.take(MAX_MESSAGE))
        }
    }

    private var statusTask: java.util.concurrent.ScheduledFuture<*>? = null
    private val statusCounter = AtomicLong()

    /** `status` every 30 s (the interval can be shortened with -Dostrel.statusIntervalMs, for tests). */
    private fun startStatusPush() {
        val every = System.getProperty("ostrel.statusIntervalMs")?.toLongOrNull()?.coerceAtLeast(50) ?: STATUS_EVERY_MS
        statusTask =
            services.scheduler.scheduleWithFixedDelay(
                { runCatching { reply("status", "s${statusCounter.incrementAndGet()}") { statusFields(this) } } },
                every,
                every,
                TimeUnit.MILLISECONDS,
            )
    }

    private fun statusFields(node: ObjectNode) {
        val rt = Runtime.getRuntime()
        node.put("heapUsedMB", (rt.totalMemory() - rt.freeMemory()) shr 20)
        node.put("heapMaxMB", rt.maxMemory() shr 20)
        node.put("activeCalls", services.runner.activeCount())
    }

    private fun unsupported(
        id: String,
        message: String,
    ) = reply("err", id) {
        put("code", "unsupported")
        put("message", message)
    }

    private fun reply(
        type: String,
        id: String,
        fill: ObjectNode.() -> Unit,
    ) {
        val node: ObjectNode = JsonNodeFactory.instance.objectNode()
        node.put("v", VERSION)
        node.put("t", type)
        node.put("id", id)
        node.fill()
        try {
            send(JsonResponses.mapper.writeValueAsString(node as JsonNode))
        } catch (e: IOException) {
            onException(e)
        }
    }

    /** NanoWSD's close codes are a fixed enum, so ours (4400, 4413) go out as a hand-built close frame. */
    private fun fail(
        code: Int,
        reason: String,
    ) {
        val payload = byteArrayOf((code shr 8).toByte(), code.toByte()) + reason.toByteArray(Charsets.UTF_8)
        try {
            sendFrame(NanoWSD.WebSocketFrame(NanoWSD.WebSocketFrame.OpCode.Close, true, payload))
        } catch (e: IOException) {
            onException(e)
        }
    }

    private companion object {
        val logger = KotlinLogging.logger {}
        const val VERSION = 1
        const val MAX_FRAME = 1 shl 20
        const val MAX_TIMEOUT_MS = 120_000L
        const val DEFAULT_LOAD_TIMEOUT_MS = 30_000L
        const val MAX_LOAD_TIMEOUT_MS = 600_000L
        const val PROGRESS_EVERY_MS = 5_000L
        const val NET_GRACE_MS = 5_000L
        const val STATUS_EVERY_MS = 30_000L
        const val MAX_NET_PER_CALL = 8
        const val MAX_NET_FRAME = 256 * 1024
        val UA_PATTERN = Regex("^[\\x20-\\x7e]{1,512}$")
        const val MAX_APK_BYTES = 128L shl 20
        const val MAX_MESSAGE = 512
        val PKG_PATTERN = Regex("^[A-Za-z0-9._-]{1,128}$")
        val FILE_PATTERN = Regex("^[A-Za-z0-9_.-]{1,64}$")
        const val CODE_PROTOCOL = 4400
        const val CODE_TOO_LARGE = 4413
        val ID_PATTERN = Regex("^[A-Za-z0-9_-]{1,128}$")
        val LIBS = listOf("1.3", "1.4", "1.5")
    }
}
