package mextensionserver.controller

import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/**
 * The signer of an APK is what the host pins, so it is only ever taken from a signature that verifies: every file in
 * the APK must be covered by one signer, and anything else (unsigned, tampered, extra files, two signers) is refused.
 */
class ApkInspectorTest {
    private fun fixture(name: String): File {
        val tmp = Files.createTempFile("apk-fixture", ".apk").toFile()
        tmp.deleteOnExit()
        ApkInspectorTest::class.java.getResourceAsStream("/signing/$name")!!.use { tmp.outputStream().use { out -> it.copyTo(out) } }
        return tmp
    }

    private fun expected(name: String) =
        ApkInspectorTest::class.java
            .getResourceAsStream("/signing/$name")!!
            .readBytes()
            .decodeToString()
            .trim()

    @Test
    fun `a correctly signed APK gives the sha256 of its signing certificate`() {
        assertEquals(expected("signer-a.sha256"), ApkInspector.verifiedSigner(fixture("signed.apk")))
    }

    @Test
    fun `the answer is lower-case hex of 64 characters`() {
        assertTrue(Regex("^[0-9a-f]{64}$").matches(ApkInspector.verifiedSigner(fixture("signed.apk"))))
    }

    @Test
    fun `an unsigned APK is refused`() {
        val e = assertFailsWith<ApkInspector.Rejected> { ApkInspector.verifiedSigner(fixture("plain.apk")) }
        assertTrue(e.message!!.contains("unsigned"), e.message)
    }

    @Test
    fun `a file changed after signing is refused`() {
        assertFailsWith<ApkInspector.Rejected> { ApkInspector.verifiedSigner(fixture("tampered.apk")) }
    }

    @Test
    fun `a file added after signing is refused`() {
        val e = assertFailsWith<ApkInspector.Rejected> { ApkInspector.verifiedSigner(fixture("extra-entry.apk")) }
        assertTrue(e.message!!.contains("evil.dex"), e.message)
    }

    @Test
    fun `an APK with two signers is refused as ambiguous`() {
        val e = assertFailsWith<ApkInspector.Rejected> { ApkInspector.verifiedSigner(fixture("two-signers.apk")) }
        assertTrue(e.message!!.contains("more than one signer"), e.message)
    }

    @Test
    fun `something that is not an archive is refused`() {
        assertFailsWith<ApkInspector.Rejected> { ApkInspector.verifiedSigner(fixture("not-a-zip.apk")) }
        assertFailsWith<ApkInspector.Rejected> { ApkInspector.verifiedSigner(File("/no/such/file.apk")) }
    }

    @Test
    fun `an empty archive is refused`() {
        val empty = Files.createTempFile("empty", ".apk").toFile().also { it.deleteOnExit() }
        java.util.zip
            .ZipOutputStream(empty.outputStream())
            .close()
        assertFailsWith<ApkInspector.Rejected> { ApkInspector.verifiedSigner(empty) }
    }

    /** Needs one real extension APK: OSTREL_TEST_APK=/path/to.apk. Skipped on machines without one. */
    @Test
    fun `a real APK gives its package, version, library version, signer and permissions`() {
        val path = System.getenv("OSTREL_TEST_APK") ?: return
        val info = ApkInspector.inspect(File(path))
        assertTrue(info.pkg.contains('.'), info.pkg)
        assertTrue(info.versionCode > 0)
        assertTrue(info.libVersion in 12..16, "library version ${info.libVersion}")
        assertTrue(Regex("^[0-9a-f]{64}$").matches(info.signerSha256))
        assertTrue(info.androidPermissions.all { it.isNotBlank() })
    }

    @Test
    fun `the library version is major times ten plus minor of the version name`() {
        assertEquals(14, ApkInspector.libVersionOf("1.4.123"))
        assertEquals(15, ApkInspector.libVersionOf("1.5"))
        assertEquals(16, ApkInspector.libVersionOf("1.6.0-beta"))
        assertEquals(0, ApkInspector.libVersionOf("x"))
        assertEquals(0, ApkInspector.libVersionOf(null))
    }
}
