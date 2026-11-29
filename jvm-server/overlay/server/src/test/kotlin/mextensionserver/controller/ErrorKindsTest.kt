package mextensionserver.controller

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class ErrorKindsTest {
    private fun npe(
        vararg frames: String,
        message: String = "Cannot invoke \"Object.getClass()\" because \"<local1>\" is null",
    ) = NullPointerException(message).also { e ->
        e.stackTrace = frames.map { StackTraceElement(it, "run", null, -1) }.toTypedArray()
    }

    @Test
    fun `a null assertion inside extension code means the page was not what the source expected`() {
        val c = ErrorKinds.classify(npe("example.ext.source.Generated", "u", "kotlin.coroutines.jvm.internal.BaseContinuationImpl"))
        assertEquals("unexpected_page", c.kind)
        assertTrue(c.message.startsWith("unexpected page"), c.message)
    }

    @Test
    fun `the first frame decides, not the helpers below it`() {
        // JDK frames on top of the extension frame still point at the extension
        val c = ErrorKinds.classify(npe("java.util.Objects", "a0", "kotlin.coroutines.jvm.internal.BaseContinuationImpl"))
        assertEquals("unexpected_page", c.kind)
    }

    @Test
    fun `a null pointer in the server's own code is a plain source error and keeps its message`() {
        val c = ErrorKinds.classify(npe("mextensionserver.impl.MihonInvoker"))
        assertEquals("source_error", c.kind)
        assertTrue(c.message.contains("getClass"), c.message)
    }

    @Test
    fun `other exceptions keep their message`() {
        val c = ErrorKinds.classify(IllegalStateException("boom"))
        assertEquals("source_error", c.kind)
        assertEquals("boom", c.message)
    }

    @Test
    fun `a null pointer with no stack is a plain source error`() {
        val e = NullPointerException("x").also { it.stackTrace = emptyArray() }
        assertEquals("source_error", ErrorKinds.classify(e).kind)
    }

    @Test
    fun `a network failure is a net error`() {
        assertEquals("net_error", ErrorKinds.classify(java.net.SocketTimeoutException("timeout")).kind)
        assertEquals("net_error", ErrorKinds.classify(java.net.UnknownHostException("host")).kind)
        assertEquals("net_error", ErrorKinds.classify(java.io.IOException("blocked by the host: policy")).kind)
    }

    @Test
    fun `a missing extension and an http failure have their own kinds`() {
        assertEquals(
            "net_error",
            ErrorKinds
                .classify(
                    eu.kanade.tachiyomi.network
                        .HttpException(403),
                ).kind,
        )
        assertEquals(
            "not_loaded",
            ErrorKinds.classify(mextensionserver.impl.MExtensionServerLoader.ExtensionNotLoadedException("x")).kind,
        )
    }
}
