package mextensionserver.controller

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.JsonNodeFactory
import com.fasterxml.jackson.databind.node.ObjectNode
import fi.iki.elonen.NanoHTTPD
import fi.iki.elonen.NanoWSD
import io.github.oshai.kotlinlogging.KotlinLogging
import mextensionserver.BuildConfig
import java.io.IOException

/**
 * The jar side of the loopback protocol (J3.2). Frames are single UTF-8 JSON objects of at most 1 MiB; the first
 * frame must be `hello`. Socket reads and writes run on the server's connection thread, never on a call thread.
 */
internal class BridgeSocket(
    handshake: NanoHTTPD.IHTTPSession,
) : NanoWSD.WebSocket(handshake) {
    private var ready = false

    override fun onOpen() {}

    override fun onClose(
        code: NanoWSD.WebSocketFrame.CloseCode?,
        reason: String?,
        initiatedByRemote: Boolean,
    ) {
        logger.info { "loopback socket closed" }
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
            ready = true
            return reply("ready", id) {
                put("server", "${BuildConfig.VERSION}-${BuildConfig.REVISION}")
                putArray("libs").apply { LIBS.forEach { add(it) } }
                put("maxCalls", MAX_CALLS)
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
            else -> unsupported(id, "unsupported type")
        }
    }

    private fun statusFields(node: ObjectNode) {
        val rt = Runtime.getRuntime()
        node.put("heapUsedMB", (rt.totalMemory() - rt.freeMemory()) shr 20)
        node.put("heapMaxMB", rt.maxMemory() shr 20)
        node.put("activeCalls", 0)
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
        const val MAX_CALLS = 4
        const val CODE_PROTOCOL = 4400
        const val CODE_TOO_LARGE = 4413
        val ID_PATTERN = Regex("^[A-Za-z0-9_-]{1,128}$")
        val LIBS = listOf("1.3", "1.4", "1.5")
    }
}
