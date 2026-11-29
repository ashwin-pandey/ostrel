package mextensionserver.net

import java.io.File
import java.io.IOException
import java.util.concurrent.ExecutorService
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** One request for the host to make. A body is inline ([body]) or, when large, a file in the shared folder ([bodyFile]). */
class NetRequest(
    /** The call it belongs to; the host is told its id and package from here, so a made-up one is refused. */
    val ctx: CallContext.Ctx,
    val method: String,
    val url: String,
    val headers: List<Pair<String, String>>,
    val body: ByteArray?,
    val bodyFile: File? = null,
) {
    val callId: String get() = ctx.callId
}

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
    init {
        LoopbackResolverProvider.noNameCache() // best effort: the JVM reads these once, so the host also passes them as options
    }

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

/**
 * Which `rpc.call` a request belongs to, so the host can count and bound it. A request runs under the context of the
 * thread that makes it (carried to OkHttp's own threads and into coroutines, not to threads the extension starts itself) and
 * never under anyone else's: a thread with no context, or whose call has ended, fails closed (N-02).
 */
object CallContext {
    class Ctx(
        val callId: String,
        deadlineNanos: Long,
        /** The source the call is for (`rpc.call` `sourceKey`), so the host can keep a solved challenge's cookies with it. */
        val sourceKey: String? = null,
        /** The package the call runs in, from the request that started it; the jar never takes it from the extension. */
        val pkg: String = "",
    ) {
        @Volatile
        var ended = false

        /** When the call runs out of time; moves later by the time the call spends waiting for the host's web view. */
        @Volatile
        var deadlineNanos: Long = deadlineNanos
            private set

        private var pausedAt = 0L

        @Synchronized
        fun pauseClock() {
            if (pausedAt == 0L) pausedAt = System.nanoTime()
        }

        @Synchronized
        fun resumeClock() {
            if (pausedAt != 0L) {
                deadlineNanos += System.nanoTime() - pausedAt
                pausedAt = 0L
            }
        }
    }

    // Not inherited: a pool thread an extension created during one call is reused by later calls, so inheriting would
    // attribute their requests to the wrong call. The context follows work explicitly (ContextExecutor, coroutines).
    private val local = ThreadLocal<Ctx?>()
    private val registry = java.util.concurrent.ConcurrentHashMap<String, Ctx>()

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

    /** Tests that make requests outside the server's own call path give their thread a call. */
    internal fun bind(ctx: Ctx?) = local.set(ctx)

    /** The calling thread's own call, if it is still running. */
    fun current(): Ctx? = local.get()?.takeIf { !it.ended }

    fun register(ctx: Ctx) {
        registry[ctx.callId] = ctx
    }

    fun ctxOf(callId: String): Ctx? = registry[callId]

    fun unregister(callId: String) {
        registry.remove(callId)?.ended = true
    }

    fun clearActive() {
        registry.values.forEach { it.ended = true }
        registry.clear()
    }

    /** True only for the very context object the jar registered for a running call: a copy made up by extension code is not. */
    fun isRegistered(ctx: Ctx): Boolean = registry[ctx.callId] === ctx && !ctx.ended

    /**
     * The context a request runs under: the thread's own, else the running call of the package whose extension class is
     * on the thread's stack (some libraries run an extension's work on pools of their own, where no context follows).
     * Never anyone else's call: no extension class on the stack, or no running call for its package, means none.
     */
    fun resolve(): Ctx? = current() ?: PackageLoaders.callOfCaller { pkg -> registry.values.filter { it.pkg == pkg && !it.ended }.maxByOrNull { it.deadlineNanos } }
}

/**
 * OkHttp opens connections on its own task threads, where the call's context is not carried, but resolves the address
 * on the calling thread. So the "address" it gets is a random 128-bit token (an IPv6 address that never leaves the
 * process) that stands for the caller's context. A socket that was created in a call uses that call's context and
 * ignores any token.
 */
internal object ContextTokens {
    private val random = java.security.SecureRandom()
    private val map =
        object : LinkedHashMap<java.nio.ByteBuffer, CallContext.Ctx>(64, 0.75f, false) {
            override fun removeEldestEntry(eldest: MutableMap.MutableEntry<java.nio.ByteBuffer, CallContext.Ctx>?) = size > 4096
        }

    @Synchronized
    fun issue(ctx: CallContext.Ctx?): ByteArray {
        if (ctx == null) throw java.net.UnknownHostException("a request needs a running call")
        val token = ByteArray(16).also(random::nextBytes)
        map[java.nio.ByteBuffer.wrap(token.copyOf())] = ctx
        return token
    }

    @Synchronized
    fun lookup(address: ByteArray?): CallContext.Ctx? {
        if (address == null || address.size != 16) return null
        return map[java.nio.ByteBuffer.wrap(address)]?.takeIf { !it.ended }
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
