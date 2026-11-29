package mextensionserver.net

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketAddress
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.UUID
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import javax.net.SocketFactory
import javax.net.ssl.SSLException

/** A one-way byte channel with a bounded buffer. The writer closes it, or fails it with an error the reader then sees. */
internal class BytePipe {
    private val chunks = LinkedBlockingQueue<ByteArray>(64)

    @Volatile
    private var closed = false

    @Volatile
    private var failure: IOException? = null
    private var current: ByteArray? = null
    private var pos = 0

    /** Blocks while the reader is behind; gives up once the reader closed its end. */
    fun write(
        b: ByteArray,
        off: Int,
        len: Int,
        readerGone: () -> Boolean,
    ) {
        var o = off
        var left = len
        while (left > 0) {
            val n = minOf(left, CHUNK)
            val piece = b.copyOfRange(o, o + n)
            while (!chunks.offer(piece, 50, TimeUnit.MILLISECONDS)) {
                if (readerGone()) throw IOException("closed")
            }
            o += n
            left -= n
        }
    }

    fun close() {
        if (closed) return
        closed = true
        chunks.offer(EOF, 1, TimeUnit.SECONDS)
    }

    fun fail(e: IOException) {
        failure = e
        close()
    }

    /** -1 at the end; throws the writer's failure, or [SocketTimeoutException] after [timeoutMs] (0 waits for ever). */
    fun read(
        buf: ByteArray,
        off: Int,
        len: Int,
        timeoutMs: Int,
    ): Int {
        if (len == 0) return 0
        var c = current
        if (c == null || pos >= c.size) {
            val next =
                if (timeoutMs >
                    0
                ) {
                    chunks.poll(timeoutMs.toLong(), TimeUnit.MILLISECONDS) ?: throw SocketTimeoutException("Read timed out")
                } else {
                    chunks.take()
                }
            if (next === EOF) {
                chunks.offer(EOF)
                failure?.let { throw it }
                return -1
            }
            c = next
            current = c
            pos = 0
        }
        val n = minOf(len, c.size - pos)
        System.arraycopy(c, pos, buf, off, n)
        pos += n
        return n
    }

    private companion object {
        val EOF = ByteArray(0)
        const val CHUNK = 16 * 1024
    }
}

/** An in-memory socket: no address, no file descriptor. Its far end is [serve], which talks to the host. */
internal class MemorySocket(
    private var ctx: CallContext.Ctx?,
) : Socket() {
    val toServer = BytePipe()
    val toClient = BytePipe()

    @Volatile
    var tls = false

    @Volatile
    private var closedFlag = false
    private var timeout = 0
    private var connected = false
    private var remote: InetSocketAddress? = null

    /** The far end has finished with this exchange (answered or refused it): nothing more will be read from the client. */
    @Volatile
    var served = false

    val isGone: Boolean get() = closedFlag

    override fun connect(
        endpoint: SocketAddress,
        timeout: Int,
    ) {
        remote = endpoint as? InetSocketAddress
        // Sockets are made on OkHttp's connect threads, which may have been started by any earlier call, so the thread's
        // context means nothing here: the call is the one the address token stands for, or there is none (N-02).
        ctx = ContextTokens.lookup(remote?.address?.address)
        val owner = ctx ?: throw java.io.IOException("a request needs a running call")
        connected = true
        val t = Thread({ HttpExchange.serve(this, owner) }, "loopback-conn")
        t.isDaemon = true
        t.start()
    }

    override fun connect(endpoint: SocketAddress) = connect(endpoint, 0)

    override fun getInputStream(): InputStream =
        object : InputStream() {
            override fun read(): Int {
                val one = ByteArray(1)
                return if (read(one, 0, 1) < 0) -1 else one[0].toInt() and 0xff
            }

            override fun read(
                b: ByteArray,
                off: Int,
                len: Int,
            ): Int {
                if (closedFlag) throw IOException("Socket closed")
                return toClient.read(b, off, len, timeout)
            }
        }

    override fun getOutputStream(): OutputStream =
        object : OutputStream() {
            override fun write(b: Int) = write(byteArrayOf(b.toByte()), 0, 1)

            override fun write(
                b: ByteArray,
                off: Int,
                len: Int,
            ) {
                if (closedFlag) throw IOException("Socket closed")
                toServer.write(b, off, len) { closedFlag || served }
            }
        }

    override fun close() {
        closedFlag = true
        toServer.close()
        toClient.close()
    }

    override fun shutdownInput() {}

    override fun shutdownOutput() = toServer.close()

    override fun isClosed() = closedFlag

    override fun isConnected() = connected

    override fun isBound() = true

    override fun isInputShutdown() = closedFlag

    override fun isOutputShutdown() = closedFlag

    override fun setSoTimeout(timeout: Int) {
        this.timeout = timeout
    }

    override fun getSoTimeout() = timeout

    override fun setTcpNoDelay(on: Boolean) {}

    override fun getTcpNoDelay() = true

    override fun setKeepAlive(on: Boolean) {}

    override fun getKeepAlive() = false

    override fun getInetAddress(): InetAddress? = remote?.address

    override fun getPort() = remote?.port ?: 0

    override fun getRemoteSocketAddress(): SocketAddress? = remote

    override fun getLocalAddress(): InetAddress = InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1))

    override fun getLocalPort() = 0

    override fun getLocalSocketAddress(): SocketAddress = InetSocketAddress(localAddress, 0)
}

/** Creates only in-memory sockets; asking for a real connection fails, so nothing can bypass the host. */
internal object MemorySocketFactory : SocketFactory() {
    override fun createSocket(): Socket = MemorySocket(null)

    private fun refuse(): Nothing = throw UnknownHostException("direct connections are not allowed")

    override fun createSocket(
        host: String?,
        port: Int,
    ): Socket = refuse()

    override fun createSocket(
        host: String?,
        port: Int,
        local: InetAddress?,
        localPort: Int,
    ): Socket = refuse()

    override fun createSocket(
        host: InetAddress?,
        port: Int,
    ): Socket = refuse()

    override fun createSocket(
        address: InetAddress?,
        port: Int,
        local: InetAddress?,
        localPort: Int,
    ): Socket = refuse()
}

/** Reads one HTTP/1.1 exchange from a [MemorySocket], gives it to the host as a `net.request`, and writes the answer back. */
internal object HttpExchange {
    private val hopByHop =
        setOf("host", "connection", "content-length", "transfer-encoding", "keep-alive", "proxy-connection", "te", "upgrade", "expect")
    private const val MAX_INLINE_BODY = 64 * 1024
    private const val MAX_LINE = 8 * 1024
    private const val MAX_HEADERS = 100
    private const val MAX_HEADER_BYTES = 64 * 1024
    private const val MAX_TIMEOUT_MS = 120_000L

    fun serve(
        sock: MemorySocket,
        ctx: CallContext.Ctx?,
    ) {
        var bodyFile: File? = null
        var replyFile: File? = null
        try {
            val request = readRequest(sock) ?: return
            val transport = LoopbackNet.transport ?: throw IOException("the host network is not connected")
            val call = ctx ?: throw IOException("a request needs a running call")
            if (call.ended) throw IOException("the call has ended")
            val remainingMs = (call.deadlineNanos - System.nanoTime()) / 1_000_000
            if (remainingMs <= 0) throw SocketTimeoutException("the call ran out of time")
            val body = request.body
            var inline: ByteArray? = null
            if (body != null && body.isNotEmpty()) {
                if (body.size <= MAX_INLINE_BODY) {
                    inline = body
                } else {
                    val dir = LoopbackNet.ioDir ?: throw IOException("no shared folder for a large body")
                    bodyFile = File(dir, "net-${UUID.randomUUID()}.bin").also { it.writeBytes(body) }
                }
            }
            val scheme = if (sock.tls) "https" else "http"
            val net =
                NetRequest(
                    call,
                    request.method,
                    "$scheme://${request.host}${request.target}",
                    request.headers,
                    inline,
                    bodyFile,
                )
            val reply =
                try {
                    transport.send(net, minOf(remainingMs, MAX_TIMEOUT_MS)) { sock.isGone }
                } finally {
                    bodyFile?.delete()
                }
            replyFile = reply.bodyFile
            writeResponse(sock, request.method, reply)
        } catch (e: NetException) {
            sock.toClient.fail(translate(e))
        } catch (e: IOException) {
            sock.toClient.fail(e)
        } catch (e: Throwable) {
            sock.toClient.fail(IOException("loopback exchange failed: ${e.javaClass.simpleName}"))
        } finally {
            replyFile?.delete()
            sock.served = true // a client still writing a refused request is told so instead of waiting
            sock.toClient.close()
        }
    }

    private class Parsed(
        val method: String,
        val target: String,
        val host: String,
        val headers: List<Pair<String, String>>,
        val body: ByteArray?,
    )

    private fun readRequest(sock: MemorySocket): Parsed? {
        val input = sock.toServer
        val first = readLine(input, MAX_LINE) ?: return null
        val parts = first.split(' ')
        if (parts.size < 3) throw IOException("bad request line")
        // The frame for the host must stay small: one oversized request must never cost every call its channel (N-03).
        if (first.length > MAX_LINE) throw IOException("request address too long")
        val headers = mutableListOf<Pair<String, String>>()
        var headerBytes = 0
        var host = ""
        var length = -1L
        var chunked = false
        var expectContinue = false
        while (true) {
            val line = readLine(input, MAX_LINE) ?: throw IOException("truncated request")
            if (line.isEmpty()) break
            headerBytes += line.length
            if (headers.size >= MAX_HEADERS || headerBytes > MAX_HEADER_BYTES) throw IOException("too many or too large request headers")
            val i = line.indexOf(':')
            if (i <= 0) throw IOException("bad header")
            val name = line.substring(0, i)
            val value = line.substring(i + 1).trim()
            when (name.lowercase()) {
                "host" -> host = value
                "content-length" -> length = value.toLongOrNull() ?: throw IOException("bad content length")
                "transfer-encoding" -> chunked = value.contains("chunked", ignoreCase = true)
                "expect" -> expectContinue = value.equals("100-continue", ignoreCase = true)
            }
            if (name.lowercase() !in hopByHop) headers += name to value
        }
        if (host.isEmpty()) throw IOException("missing Host")
        if (expectContinue) writeRaw(sock, "HTTP/1.1 100 Continue\r\n\r\n".toByteArray())
        val body =
            when {
                chunked -> readChunked(input)
                length > 0 -> readExactly(input, length)
                else -> null
            }
        return Parsed(parts[0], parts[1], host, headers, body)
    }

    private fun readLine(
        pipe: BytePipe,
        max: Int = 64 * 1024,
    ): String? {
        val out = ByteArrayOutputStream()
        val one = ByteArray(1)
        while (true) {
            if (pipe.read(one, 0, 1, 0) < 0) return if (out.size() == 0) null else throw IOException("truncated request")
            val b = one[0].toInt()
            if (b == '\n'.code) break
            if (b != '\r'.code) out.write(b)
            if (out.size() > max) throw IOException("request line too long")
        }
        return out.toString(Charsets.ISO_8859_1)
    }

    private fun readExactly(
        pipe: BytePipe,
        n: Long,
    ): ByteArray {
        if (n > MAX_REQUEST_BODY) throw IOException("request body too large")
        val out = ByteArray(n.toInt())
        var got = 0
        while (got < out.size) {
            val r = pipe.read(out, got, out.size - got, 0)
            if (r < 0) throw IOException("truncated request body")
            got += r
        }
        return out
    }

    private fun readChunked(pipe: BytePipe): ByteArray {
        val out = ByteArrayOutputStream()
        while (true) {
            val size = readLine(pipe)?.substringBefore(';')?.trim()?.toLongOrNull(16) ?: throw IOException("bad chunk")
            if (size == 0L) {
                while (true) if (readLine(pipe).isNullOrEmpty()) break
                return out.toByteArray()
            }
            if (out.size() + size > MAX_REQUEST_BODY) throw IOException("request body too large")
            out.write(readExactly(pipe, size))
            readLine(pipe) // the CRLF after the chunk
        }
    }

    private const val MAX_REQUEST_BODY = 2L * 1024 * 1024 // the host refuses more than 2 MB anyway

    private fun writeRaw(
        sock: MemorySocket,
        bytes: ByteArray,
    ) = sock.toClient.write(bytes, 0, bytes.size) { sock.isGone }

    private fun writeResponse(
        sock: MemorySocket,
        method: String,
        reply: NetReply,
    ) {
        val noBody = method == "HEAD" || reply.status in 100..199 || reply.status == 204 || reply.status == 304
        val length = reply.bodyFile?.length() ?: (reply.body?.size ?: 0).toLong()
        val head = StringBuilder("HTTP/1.1 ${reply.status} \r\n")
        for ((n, v) in reply.headers) {
            val ln = n.lowercase()
            if (ln in setOf("content-length", "transfer-encoding", "connection", "keep-alive", "content-encoding")) {
                if (ln == "content-length" && method == "HEAD") head.append("Content-Length: ").append(v.trim()).append("\r\n")
                continue
            }
            head
                .append(n)
                .append(": ")
                .append(v)
                .append("\r\n")
        }
        if (!noBody) head.append("Content-Length: ").append(length).append("\r\n")
        head.append("Connection: close\r\n\r\n")
        writeRaw(sock, head.toString().toByteArray(Charsets.ISO_8859_1))
        if (noBody) return
        val file = reply.bodyFile
        if (file != null) {
            file.inputStream().use { input ->
                val buf = ByteArray(16 * 1024)
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    sock.toClient.write(buf, 0, n) { sock.isGone }
                }
            }
        } else {
            reply.body?.let { sock.toClient.write(it, 0, it.size) { sock.isGone } }
        }
    }

    private fun translate(e: NetException): IOException =
        when (e.code) {
            "timeout" -> SocketTimeoutException(e.message)
            "dns" -> UnknownHostException(e.message)
            "tls" -> SSLException(e.message)
            "aborted" -> IOException("Canceled")
            "blocked" -> IOException("blocked by the host: ${e.message}")
            else -> IOException("${e.code}: ${e.message}")
        }
}
