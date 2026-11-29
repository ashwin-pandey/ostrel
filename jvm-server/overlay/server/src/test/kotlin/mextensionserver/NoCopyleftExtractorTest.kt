package mextensionserver

import kotlin.test.Test
import kotlin.test.assertFailsWith

/** The GPLv3 video extractor must not be on the classpath of the Ostrel jar (decision J0.4). */
class NoCopyleftExtractorTest {
    @Test
    fun `the extractor library is not present`() {
        assertFailsWith<ClassNotFoundException> { Class.forName("org.schabi.newpipe.extractor.NewPipe") }
    }

    @Test
    fun `the resolver classes that used it are gone`() {
        assertFailsWith<ClassNotFoundException> { Class.forName("mextensionserver.impl.YouTubeResolver") }
        assertFailsWith<ClassNotFoundException> { Class.forName("mextensionserver.controller.YouTubeHandler") }
    }
}
