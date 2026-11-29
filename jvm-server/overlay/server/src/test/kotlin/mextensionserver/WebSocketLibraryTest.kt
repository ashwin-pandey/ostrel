package mextensionserver

import kotlin.test.Test
import kotlin.test.assertTrue

/**
 * The WebSocket library has to run on the iOS VM, which has no sun.misc and no native libraries (decision for the
 * loopback channel, J3.2): fail if its bytecode reaches for either, or for reflection.
 */
class WebSocketLibraryTest {
    private val classes =
        listOf(
            "NanoWSD",
            "NanoWSD\$WebSocket",
            "NanoWSD\$WebSocketFrame",
            "NanoWSD\$WebSocketFrame\$CloseFrame",
            "NanoWSD\$WebSocketFrame\$OpCode",
            "NanoWSD\$WebSocketFrame\$CloseCode",
            "NanoWSD\$State",
            "NanoWSD\$WebSocketException",
        )
    private val banned = listOf("sun/misc", "jdk/internal", "java/lang/reflect", "loadLibrary", "java/lang/invoke/MethodHandles")

    @Test
    fun `the library does not use unsafe, native libraries or reflection`() {
        for (name in classes) {
            val bytes =
                NanoWSDMarker::class.java.classLoader
                    .getResourceAsStream("fi/iki/elonen/$name.class")
                    ?.readBytes() ?: error("missing class $name")
            val text = String(bytes, Charsets.ISO_8859_1)
            for (b in banned) assertTrue(!text.contains(b), "$name mentions $b")
        }
    }
}

private object NanoWSDMarker
