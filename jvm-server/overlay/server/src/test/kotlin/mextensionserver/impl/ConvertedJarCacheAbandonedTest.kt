package mextensionserver.impl

import java.io.File
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** A conversion the call gave up on still helps the next load, when it does finish. */
class ConvertedJarCacheAbandonedTest {
    private val root = Files.createTempDirectory("converted-jars-abandoned-").toFile()

    @Test
    fun `a conversion that finishes after its call gave up is kept, so the next load is instant`() {
        val cache = ConvertedJarCache(root, "r1")
        val started = CountDownLatch(1)
        val finish = CountDownLatch(1)
        val done = CountDownLatch(1)
        val worker =
            Thread {
                cache.materialize("abc", File.createTempFile("extension-", ".jar")) { jar ->
                    started.countDown()
                    // ignores the interrupt, as a conversion stuck in code that does not look at it would
                    while (finish.count > 0) Thread.onSpinWait()
                    jar.writeText("converted")
                }
                done.countDown()
            }
        worker.isDaemon = true
        worker.start()
        assertTrue(started.await(5, TimeUnit.SECONDS))
        worker.interrupt() // the call's time ran out
        finish.countDown()
        assertTrue(done.await(5, TimeUnit.SECONDS))

        var conversions = 0
        val next = File.createTempFile("extension-", ".jar")
        cache.materialize("abc", next) {
            conversions++
        }
        assertEquals(0, conversions)
        assertEquals("converted", next.readText())
    }

    @Test
    fun `a conversion cut short keeps nothing`() {
        val cache = ConvertedJarCache(root, "r1")
        runCatching {
            cache.materialize("abc", File.createTempFile("extension-", ".jar")) { jar ->
                jar.writeText("half")
                throw java.util.concurrent.CancellationException("conversion cancelled")
            }
        }
        var conversions = 0
        cache.materialize("abc", File.createTempFile("extension-", ".jar")) {
            conversions++
            it.writeText("whole")
        }
        assertEquals(1, conversions)
    }
}
