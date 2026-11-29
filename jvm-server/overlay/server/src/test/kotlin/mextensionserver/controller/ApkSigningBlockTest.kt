package mextensionserver.controller

import mextensionserver.controller.TestApkSigner.Algo
import mextensionserver.controller.TestApkSigner.Fault
import mextensionserver.controller.TestApkSigner.key
import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** APK Signature Scheme v2 and v3: what the host pins as a package's identity must come from a signature that checks out. */
class ApkSigningBlockTest {
    private fun file(bytes: ByteArray): File =
        Files.createTempFile("signed", ".apk").toFile().also {
            it.writeBytes(bytes)
            it.deleteOnExit()
        }

    private fun expected(name: String) =
        ApkSigningBlockTest::class.java
            .getResourceAsStream("/signing/signer-$name.sha256")!!
            .readBytes()
            .decodeToString()
            .trim()

    private val plain get() = TestApkSigner.zip(TestApkSigner.sample)

    private fun signed(
        scheme: Int,
        alias: String = "a",
        algo: Algo = Algo.RSA_PKCS1_SHA256,
        fault: Fault = Fault(),
        zip: ByteArray = plain,
    ) = TestApkSigner.sign(zip, scheme, listOf(Triple(key(alias), algo, fault)))

    private fun rejected(
        bytes: ByteArray,
        part: String? = null,
    ) {
        val e = assertFailsWith<ApkInspector.Rejected> { ApkSigningBlock.verifiedSigner(file(bytes)) }
        if (part != null) assertTrue(e.message!!.contains(part), e.message)
    }

    @Test
    fun `a v2 signature with RSA gives the sha256 of the signing certificate`() =
        assertEquals(expected("a"), ApkSigningBlock.verifiedSigner(file(signed(2))))

    @Test
    fun `v2 with ECDSA, RSA-PSS and SHA-512 digests`() {
        assertEquals(expected("e"), ApkSigningBlock.verifiedSigner(file(signed(2, "e", Algo.ECDSA_SHA256))))
        assertEquals(expected("a"), ApkSigningBlock.verifiedSigner(file(signed(2, "a", Algo.RSA_PSS_SHA256))))
        assertEquals(expected("b"), ApkSigningBlock.verifiedSigner(file(signed(2, "b", Algo.RSA_PKCS1_SHA512))))
    }

    @Test
    fun `a v3 signature works too`() {
        assertEquals(expected("a"), ApkSigningBlock.verifiedSigner(file(signed(3))))
        assertEquals(expected("e"), ApkSigningBlock.verifiedSigner(file(signed(3, "e", Algo.ECDSA_SHA256))))
    }

    @Test
    fun `an archive with a comment after the central directory still verifies`() =
        assertEquals(
            expected("a"),
            ApkSigningBlock.verifiedSigner(file(signed(2, zip = TestApkSigner.zip(TestApkSigner.sample, "a comment")))),
        )

    @Test
    fun `an archive with no signing block gives null so the caller can try v1`() = assertNull(ApkSigningBlock.verifiedSigner(file(plain)))

    @Test
    fun `changing a file after signing is refused`() {
        val s = signed(2)
        s[60] = (s[60].toInt() xor 1).toByte() // inside the first entry's data
        rejected(s)
    }

    @Test
    fun `changing the central directory after signing is refused`() {
        val s = signed(2)
        val at = String(s, Charsets.ISO_8859_1).lastIndexOf("a.txt")
        s[at] = 'z'.code.toByte()
        rejected(s)
    }

    @Test
    fun `a flipped signature, a wrong content digest, a swapped key or a swapped certificate are refused`() {
        rejected(signed(2, fault = Fault(flipSignature = true)), "signature")
        rejected(signed(2, fault = Fault(wrongDigest = true)), "digest")
        rejected(signed(2, fault = Fault(publicKeyOf = "b")), "public key")
        rejected(signed(2, fault = Fault(certOf = "b")), "certificate")
        rejected(signed(3, fault = Fault(flipSignature = true)), "signature")
    }

    @Test
    fun `an algorithm the verifier does not know is refused rather than skipped`() =
        rejected(signed(2, fault = Fault(algoId = 0x7777)), "algorithm")

    @Test
    fun `two signers are refused as ambiguous`() {
        val two =
            TestApkSigner.sign(
                plain,
                2,
                listOf(Triple(key("a"), Algo.RSA_PKCS1_SHA256, Fault()), Triple(key("b"), Algo.RSA_PKCS1_SHA256, Fault())),
            )
        rejected(two, "more than one signer")
    }

    @Test
    fun `a damaged signing block is refused`() {
        val s = signed(2)
        val at = String(s, Charsets.ISO_8859_1).indexOf("APK Sig Block 42") - 20
        s[at] = 0x7f
        rejected(s)
    }

    @Test
    fun `the inspector uses the block when there is one, and never falls back to v1 when the block is bad`() {
        val v1 = ApkSigningBlockTest::class.java.getResourceAsStream("/signing/signed.apk")!!.readBytes() // a valid v1 signature by key a
        assertEquals(
            expected("e"),
            ApkInspector.verifiedSigner(file(signed(2, "e", Algo.ECDSA_SHA256, zip = v1))),
            "the v2 signer wins over the v1 one",
        )
        assertFailsWith<ApkInspector.Rejected> {
            ApkInspector.verifiedSigner(
                file(signed(2, fault = Fault(flipSignature = true), zip = v1)),
            )
        }
        assertEquals(expected("a"), ApkInspector.verifiedSigner(file(v1)), "no block: the v1 signature is used")
    }

    @Test
    fun `when an id appears twice the first pair is the one that counts, as on Android (Q-01)`() {
        // the first pair is damaged, the second is fine: a verifier that took the last would accept this
        val bytes = TestApkSigner.sign(plain, 2, listOf(Triple(key("a"), Algo.RSA_PKCS1_SHA256, Fault())), leadingInvalidPair = true)
        rejected(bytes)
    }

    @Test
    fun `a key weaker than RSA 2048 is refused even when its signature verifies (Q-02)`() {
        val weak = TestApkSigner.weakKey()
        val bytes = TestApkSigner.sign(plain, 2, listOf(Triple(weak, Algo.RSA_PKCS1_SHA256, Fault())))
        rejected(bytes, "key is too weak")
    }

    @Test
    fun `key strength floor, RSA 2048 and EC 256`() {
        val rsa2048 = java.security.KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair().public
        val rsa1024 = java.security.KeyPairGenerator.getInstance("RSA").apply { initialize(1024) }.generateKeyPair().public
        val p256 = java.security.KeyPairGenerator.getInstance("EC").apply { initialize(java.security.spec.ECGenParameterSpec("secp256r1")) }.generateKeyPair().public
        ApkSigningBlock.requireStrongKey(rsa2048)
        ApkSigningBlock.requireStrongKey(p256)
        assertFailsWith<ApkInspector.Rejected> { ApkSigningBlock.requireStrongKey(rsa1024) }
        // a 192-bit curve (not available from the JDK any more): only its size matters to the check
        val p192 = java.math.BigInteger.ONE.shiftLeft(192).subtract(java.math.BigInteger.ONE.shiftLeft(64)).subtract(java.math.BigInteger.ONE)
        val spec =
            java.security.spec.ECParameterSpec(
                java.security.spec.EllipticCurve(java.security.spec.ECFieldFp(p192), java.math.BigInteger.ONE, java.math.BigInteger.ONE),
                java.security.spec.ECPoint(java.math.BigInteger.ONE, java.math.BigInteger.ONE),
                p192,
                1,
            )
        val weakEc =
            object : java.security.interfaces.ECPublicKey {
                override fun getAlgorithm() = "EC"

                override fun getFormat() = "X.509"

                override fun getEncoded() = ByteArray(0)

                override fun getW() = java.security.spec.ECPoint(java.math.BigInteger.ONE, java.math.BigInteger.ONE)

                override fun getParams() = spec
            }
        assertFailsWith<ApkInspector.Rejected> { ApkSigningBlock.requireStrongKey(weakEc) }
    }

    /** External check against real APKs: OSTREL_TEST_APK_DIR=/folder of .apk files; every one must verify to a 64-digit signer. */
    @Test
    fun `real APKs verify`() {
        val dir = System.getenv("OSTREL_TEST_APK_DIR") ?: return
        val apks = File(dir).listFiles { f -> f.name.endsWith(".apk") }!!.toList()
        val failures =
            apks.mapNotNull { f ->
                runCatching { ApkInspector.verifiedSigner(f) }.exceptionOrNull()?.let { "${f.name}: ${it.message}" }
            }
        assertTrue(failures.isEmpty(), "${failures.size} of ${apks.size} refused: ${failures.take(3)}")
    }
}
