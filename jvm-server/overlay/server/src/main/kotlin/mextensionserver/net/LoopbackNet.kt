package mextensionserver.net

import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentLinkedDeque
import java.util.concurrent.ExecutorService
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** One request for the host to make. A body is inline ([body]) or, when large, a file in the shared folder ([bodyFile]). */
class NetRequest(
    val callId: String,
    val method: String,
    val url: String,
    val headers: List<Pair<String, String>>,
    val body: ByteArray?,
    val bodyFile: File? = null,
)

/** The host's answer. A body is inline ([body]) or a file in the shared folder ([bodyFile]), which the reader deletes. */
class NetReply(
    val status: Int,
    val headers: List<Pair<String, String>>,
    val finalUrl: String,
    val body: ByteArray?,
    val bodyFile: File?,
)

/** A failure reported by the host (`net.err`): timeout, aborted, blocked, too_large, tls, dns, network, unsupported_method. */
class NetException(
    val code: String,
    message: String,
) : IOException(message)

/** Sends a request to the host and waits for its answer. Throws [NetException]. */
interface NetTransport {
    fun send(
        req: NetRequest,
        timeoutMs: Long,
        cancelled: () -> Boolean,
    ): NetReply
}

/** The jar's one network exit and its settings. */
object LoopbackNet {
    /**
     * Makes [builder]'s client talk only to the host: its connections are in-memory pipes with no address, whose far
     * end turns each HTTP exchange into one `net.request`. OkHttp's own pipeline (redirects, interceptors, timeouts,
     * cancel) is unchanged. Outside loopback-only mode the builder is left as it is.
     */
    fun install(builder: okhttp3.OkHttpClient.Builder): okhttp3.OkHttpClient.Builder {
        if (!loopbackOnly) return builder
        return builder
            .socketFactory(MemorySocketFactory)
            .sslSocketFactory(PassthroughTls.factory, PassthroughTls.trustManager)
            .hostnameVerifier { _, _ -> true }
            .dns { host -> listOf(java.net.InetAddress.getByAddress(host, ContextTokens.issue(CallContext.resolve()))) }
            .proxy(java.net.Proxy.NO_PROXY)
            .cookieJar(okhttp3.CookieJar.NO_COOKIES) // cookies belong to the host's jar
            .cache(null) // a cache needs the TLS certificates of an https reply, which an in-memory connection has none of
            .retryOnConnectionFailure(false)
            .protocols(listOf(okhttp3.Protocol.HTTP_1_1))
            .connectionPool(okhttp3.ConnectionPool(0, 1, TimeUnit.SECONDS))
            .dispatcher(okhttp3.Dispatcher(ContextExecutor.newPool()))
    }

    @Volatile
    var transport: NetTransport? = null

    /** The host's web view, for bot-protection challenges; null when no host is connected. */
    @Volatile
    var web: WebTransport? = null

    /** True for the embedded iOS jar: with no host connection requests fail instead of opening a connection. */
    @Volatile
    var loopbackOnly: Boolean = false

    /** The host's default User-Agent (one host-owned constant, sent in `hello`); null until the host says. */
    @Volatile
    var userAgent: String? = null

    /** The folder shared with the host for large bodies. */
    @Volatile
    var ioDir: File? = null
}

/** Which `rpc.call` a request belongs to, so the host can count and bound it. */
object CallContext {
    class Ctx(
        val callId: String,
        val deadlineNanos: Long,
        /** The source the call is for (`rpc.call` `sourceKey`), so the host can keep a solved challenge's cookies with it. */
        val sourceKey: String? = null,
    )

    private val local = ThreadLocal<Ctx?>()
    private val active = ConcurrentLinkedDeque<Ctx>()

    fun <T> with(
        ctx: Ctx,
        block: () -> T,
    ): T {
        val before = local.get()
        local.set(ctx)
        try {
            return block()
        } finally {
            local.set(before)
        }
    }

    fun current(): Ctx? = local.get()

    fun register(ctx: Ctx) {
        active.addLast(ctx)
    }

    fun unregister(callId: String) {
        active.removeIf { it.callId == callId }
    }

    fun clearActive() = active.clear()

    /** The thread's own call, else the oldest running one (a request made from a thread the context did not follow). */
    fun resolve(): Ctx? = current() ?: active.peekFirst()
}

/**
 * OkHttp opens connections on its own task threads, where the call's context is not carried, but resolves the address
 * on the calling thread. So the "address" it gets is a loopback token that stands for the caller's context.
 */
internal object ContextTokens {
    private val map =
        object : LinkedHashMap<Int, CallContext.Ctx?>(64, 0.75f, false) {
            override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Int, CallContext.Ctx?>?) = size > 4096
        }
    private var next = 0

    @Synchronized
    fun issue(ctx: CallContext.Ctx?): ByteArray {
        val id = (next++) and 0xFFFFFF
        map[id] = ctx
        return byteArrayOf(127, (id shr 16).toByte(), (id shr 8).toByte(), id.toByte())
    }

    @Synchronized
    fun lookup(address: ByteArray?): CallContext.Ctx? {
        if (address == null || address.size != 4 || address[0].toInt() != 127) return null
        val id = ((address[1].toInt() and 0xff) shl 16) or ((address[2].toInt() and 0xff) shl 8) or (address[3].toInt() and 0xff)
        return map[id]
    }
}

/** A thread pool whose tasks run in the call context of whoever submitted them (OkHttp's dispatcher threads). */
object ContextExecutor {
    fun newPool(): ExecutorService =
        object : ThreadPoolExecutor(0, Int.MAX_VALUE, 60L, TimeUnit.SECONDS, SynchronousQueue(), { r ->
            Thread(r, "OkHttp Dispatcher").apply {
                isDaemon =
                    true
            }
        }) {
            override fun execute(command: Runnable) {
                val ctx = CallContext.current()
                super.execute(if (ctx == null) command else Runnable { CallContext.with(ctx) { command.run() } })
            }
        }
}
