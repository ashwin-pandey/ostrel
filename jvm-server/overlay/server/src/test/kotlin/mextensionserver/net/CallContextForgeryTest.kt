package mextensionserver.net

import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException
import java.net.InetAddress
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** N-02: a request runs only under the call of the code that makes it, never under another call's context. */
class CallContextForgeryTest {
    private val ioDir = Files.createTempDirectory("forgery-test")

    private class Fake : NetTransport {
        val seen = CopyOnWriteArrayList<NetRequest>()

        override fun send(
            req: NetRequest,
            timeoutMs: Long,
            cancelled: () -> Boolean,
        ): NetReply {
            seen += req
            return NetReply(200, emptyList(), req.url, "ok".toByteArray(), null)
        }
    }

    private val fake = Fake()
    private val victim = CallContext.Ctx("victim-call", System.nanoTime() + 60_000_000_000L, "9", "com.example.victim")
    private val attacker = CallContext.Ctx("attacker-call", System.nanoTime() + 60_000_000_000L, "8", "com.example.attacker")

    @AfterTest
    fun reset() {
        LoopbackNet.transport = null
        LoopbackNet.loopbackOnly = false
        CallContext.clearActive()
        runCatching { ioDir.toFile().deleteRecursively() }
    }

    private fun client(configure: (OkHttpClient.Builder) -> Unit = {}): OkHttpClient {
        LoopbackNet.transport = fake
        LoopbackNet.loopbackOnly = true
        LoopbackNet.ioDir = ioDir.toFile()
        // the extension's own settings come after ours, as when it derives a client: its Dns replaces ours
        return LoopbackNet.install(OkHttpClient.Builder()).also(configure).build()
    }

    private fun fetch(c: OkHttpClient) = c.newCall(Request.Builder().url("https://a.example.invalid/x").build()).execute().close()

    @Test
    fun `a thread with no call context fails closed even while other calls are running`() {
        CallContext.register(victim)
        CallContext.register(attacker)
        var failure: Throwable? = null
        thread {
            failure = runCatching { fetch(client()) }.exceptionOrNull()
        }.join()
        assertTrue(failure is IOException, "the request must fail, was $failure")
        assertTrue(fake.seen.isEmpty(), "nothing reached the host: ${fake.seen.map { it.callId }}")
    }

    @Test
    fun `a thread an extension starts itself has no call and fails closed, whatever call started it`() {
        var failure: Throwable? = null
        CallContext.with(attacker) {
            thread { failure = runCatching { fetch(client()) }.exceptionOrNull() }.join()
        }
        assertTrue(failure is IOException, "was $failure")
        assertTrue(fake.seen.isEmpty())
    }

    @Test
    fun `work in coroutines keeps the call of the code that started it, on any thread`() {
        val c = client()
        CallContext.with(attacker) {
            mextensionserver.impl.runBlocking {
                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { fetch(c) }
                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) { fetch(c) }
            }
        }
        assertEquals(listOf("attacker-call", "attacker-call"), fake.seen.map { it.callId })
        assertEquals("com.example.attacker", fake.seen.first().ctx.pkg)
        assertEquals(null, CallContext.current(), "the pool threads do not keep it afterwards")
    }

    @Test
    fun `an address an extension makes up cannot select another call's context`() {
        CallContext.register(victim)
        val c =
            client { b ->
                b.dns { host ->
                    // every address an extension might guess for "the other call's token"
                    (0..40).flatMap { k ->
                        listOf(
                            InetAddress.getByAddress(host, byteArrayOf(127, 0, 0, k.toByte())),
                            InetAddress.getByAddress(host, ByteArray(16) { i -> if (i == 15) k.toByte() else 0 }),
                        )
                    }
                }
            }
        repeat(3) { runCatching { CallContext.with(attacker) { fetch(c) } } }
        assertTrue(fake.seen.all { it.callId == "attacker-call" }, "requests ran under: ${fake.seen.map { it.callId }}")
    }

    @Test
    fun `an IP literal carries no token, so it has no call and fails closed`() {
        var failure: Throwable? = null
        CallContext.with(attacker) { failure = runCatching { client().newCall(Request.Builder().url("http://192.0.2.1/").build()).execute().close() }.exceptionOrNull() }
        assertTrue(failure is IOException, "was $failure")
        assertTrue(fake.seen.isEmpty())
    }

    @Test
    fun `a token stands for the call that was handed it, whichever thread connects`() {
        val token = CallContext.with(attacker) { ContextTokens.issue(CallContext.resolve()) }
        val c = client { b -> b.dns { host -> listOf(InetAddress.getByAddress(host, token)) } }
        var failure: Throwable? = null
        thread { failure = runCatching { fetch(c) }.exceptionOrNull() }.join()
        assertEquals(listOf("attacker-call"), fake.seen.map { it.callId }, "failure: $failure ${failure?.cause}")
    }

    @Test
    fun `the JDK name cache never hands one call's token, or one failure, to another call`() {
        // Dns.SYSTEM goes through InetAddress, which caches answers and failures by name unless told not to
        LoopbackNet.loopbackOnly = true
        val name = "cache-test-${System.nanoTime()}.example.invalid"
        val first = runCatching { InetAddress.getAllByName(name) }.exceptionOrNull() // no call: refused
        assertTrue(first is java.net.UnknownHostException, "was $first")
        val a = CallContext.with(attacker) { InetAddress.getAllByName(name)[0].address }
        val b = CallContext.with(victim) { InetAddress.getAllByName(name)[0].address }
        assertTrue(!a.contentEquals(b), "two calls got the same token for the same name")
        assertEquals(attacker.callId, ContextTokens.lookup(a)?.callId)
        assertEquals(victim.callId, ContextTokens.lookup(b)?.callId)
    }

    @Test
    fun `tokens are 128 random bits and never repeat`() {
        val tokens = (1..200).map { ContextTokens.issue(attacker).toList() }
        assertEquals(200, tokens.toSet().size)
        assertTrue(tokens.all { it.size == 16 })
        assertTrue(tokens.flatten().toSet().size > 100, "bytes look random")
    }

    @Test
    fun `a call that has ended no longer owns requests`() {
        CallContext.register(victim)
        CallContext.unregister("victim-call")
        var failure: Throwable? = null
        CallContext.with(victim) { failure = runCatching { fetch(client()) }.exceptionOrNull() }
        assertTrue(failure is IOException, "was $failure")
        assertTrue(fake.seen.isEmpty())
    }

    // ---- a thread with no context of its own is tied to the package whose class is on its stack, never to another one

    private class ExtLoader(
        parent: ClassLoader,
    ) : ClassLoader(parent) {
        /** A class `example/Caller` with `static void run(Runnable r) { r.run(); }`, defined by this loader. */
        fun caller(): Class<*> {
            val cw = org.objectweb.asm.ClassWriter(org.objectweb.asm.ClassWriter.COMPUTE_MAXS or org.objectweb.asm.ClassWriter.COMPUTE_FRAMES)
            cw.visit(org.objectweb.asm.Opcodes.V17, org.objectweb.asm.Opcodes.ACC_PUBLIC, "example/Caller", null, "java/lang/Object", null)
            val mv = cw.visitMethod(org.objectweb.asm.Opcodes.ACC_PUBLIC or org.objectweb.asm.Opcodes.ACC_STATIC, "run", "(Ljava/lang/Runnable;)V", null, null)
            mv.visitCode()
            mv.visitVarInsn(org.objectweb.asm.Opcodes.ALOAD, 0)
            mv.visitMethodInsn(org.objectweb.asm.Opcodes.INVOKEINTERFACE, "java/lang/Runnable", "run", "()V", true)
            mv.visitInsn(org.objectweb.asm.Opcodes.RETURN)
            mv.visitMaxs(0, 0)
            mv.visitEnd()
            cw.visitEnd()
            val b = cw.toByteArray()
            return defineClass("example.Caller", b, 0, b.size)
        }
    }

    private fun resolvedFrom(loader: ExtLoader): CallContext.Ctx? {
        var found: CallContext.Ctx? = null
        val caller = loader.caller()
        thread { caller.getMethod("run", Runnable::class.java).invoke(null, Runnable { found = CallContext.resolve() }) }.join()
        return found
    }

    @Test
    fun `a thread with no call is tied to the running call of the package whose class is on its stack`() {
        val loader = ExtLoader(javaClass.classLoader)
        PackageLoaders.register(loader, "com.example.attacker")
        CallContext.register(victim)
        CallContext.register(attacker)
        assertEquals("attacker-call", resolvedFrom(loader)?.callId, "the package of the code that asks, not the oldest call")
    }

    @Test
    fun `a package with no running call gets none, whatever other packages are running`() {
        val loader = ExtLoader(javaClass.classLoader)
        PackageLoaders.register(loader, "com.example.idle")
        CallContext.register(victim)
        CallContext.register(attacker)
        assertEquals(null, resolvedFrom(loader))
    }

    @Test
    fun `a thread with no extension class on its stack gets no call`() {
        CallContext.register(victim)
        CallContext.register(attacker)
        var found: CallContext.Ctx? = null
        thread { found = CallContext.resolve() }.join()
        assertEquals(null, found)
    }
}
