package mextensionserver

import okhttp3.CompressionInterceptor.DecompressionAlgorithm
import okio.Buffer
import okio.buffer
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

/** Zstandard responses are decoded in pure Java: the native JNI library cannot load on iOS (J3.4). */
class ZstdAdapterTest {
    // Extension bytecode reaches the algorithm through the static INSTANCE field, so the test does the same.
    private val zstd = Class.forName("okhttp3.zstd.Zstd").getField("INSTANCE").get(null) as DecompressionAlgorithm

    // "hello ostrel\n" compressed by the reference tool
    private val hello = "28b52ffd200d69000068656c6c6f206f737472656c0a".chunked(2).map { it.toInt(16).toByte() }.toByteArray()

    @Test
    fun `announces the zstd encoding`() = assertEquals("zstd", zstd.encoding)

    @Test
    fun `decodes without native code`() {
        val text = zstd.decompress(Buffer().write(hello)).buffer().readUtf8()
        assertEquals("hello ostrel\n", text)
    }

    @Test
    fun `reports malformed data as an IO error`() {
        assertFailsWith<java.io.IOException> {
            zstd.decompress(Buffer().write(hello.copyOf(10))).buffer().readUtf8()
        }
    }

    @Test
    fun `the native binding classes are not in the jar`() {
        assertFailsWith<ClassNotFoundException> { Class.forName("com.squareup.zstd.JniZstdKt") }
    }
}
