package mextensionserver.controller

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.Signature
import java.security.cert.X509Certificate
import java.security.spec.MGF1ParameterSpec
import java.security.spec.PSSParameterSpec
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** Builds APKs with a v2 or v3 signing block, for tests only. It is written from the format description, nothing is shared with the verifier. */
object TestApkSigner {
    class Key(
        val priv: PrivateKey,
        val cert: X509Certificate,
    )

    enum class Algo(
        val id: Int,
        val jca: String,
        val sha512: Boolean,
    ) {
        RSA_PKCS1_SHA256(0x0103, "SHA256withRSA", false),
        RSA_PKCS1_SHA512(0x0104, "SHA512withRSA", true),
        RSA_PSS_SHA256(0x0101, "RSASSA-PSS", false),
        ECDSA_SHA256(0x0201, "SHA256withECDSA", false),
    }

    /** What to do wrong, so the verifier can be shown to notice. */
    class Fault(
        val flipSignature: Boolean = false,
        val wrongDigest: Boolean = false,
        val publicKeyOf: String? = null,
        val certOf: String? = null,
        val algoId: Int? = null,
    )

    private val keystore: KeyStore by lazy {
        KeyStore.getInstance("PKCS12").also { ks ->
            TestApkSigner::class.java.getResourceAsStream("/signing/test-keys.p12")!!.use { ks.load(it, "testpass".toCharArray()) }
        }
    }

    private val weakStore: KeyStore by lazy {
        KeyStore.getInstance("PKCS12").also { ks ->
            TestApkSigner::class.java.getResourceAsStream("/signing/weak-keys.p12")!!.use { ks.load(it, "testpass".toCharArray()) }
        }
    }

    fun key(alias: String) =
        Key(keystore.getKey(alias, "testpass".toCharArray()) as PrivateKey, keystore.getCertificate(alias) as X509Certificate)

    /** A deliberately weak key (RSA 1024), to show the verifier refuses it. */
    fun weakKey() = Key(weakStore.getKey("w1024", "testpass".toCharArray()) as PrivateKey, weakStore.getCertificate("w1024") as X509Certificate)

    fun zip(
        entries: List<Pair<String, ByteArray>>,
        comment: String? = null,
    ): ByteArray {
        val out = ByteArrayOutputStream()
        ZipOutputStream(out).use { z ->
            for ((n, d) in entries) {
                z.putNextEntry(ZipEntry(n))
                z.write(d)
                z.closeEntry()
            }
            comment?.let { z.setComment(it) }
        }
        return out.toByteArray()
    }

    val sample =
        listOf(
            "a.txt" to "first entry\n".toByteArray(),
            "dir/b.bin" to ByteArray(3000) { (it * 7).toByte() },
            "classes.dex" to "not really dex\n".toByteArray(),
        )

    private fun le32(v: Int) =
        ByteBuffer
            .allocate(4)
            .order(ByteOrder.LITTLE_ENDIAN)
            .putInt(v)
            .array()

    private fun le64(v: Long) =
        ByteBuffer
            .allocate(8)
            .order(ByteOrder.LITTLE_ENDIAN)
            .putLong(v)
            .array()

    private fun lp(b: ByteArray) = le32(b.size) + b

    private fun seq(items: List<ByteArray>) = lp(items.fold(ByteArray(0)) { acc, i -> acc + lp(i) })

    private fun eocdOffset(zip: ByteArray): Int {
        for (i in zip.size - 22 downTo maxOf(0, zip.size - 22 - 65535)) {
            if (zip[i] == 0x50.toByte() &&
                zip[i + 1] == 0x4b.toByte() &&
                zip[i + 2] == 0x05.toByte() &&
                zip[i + 3] == 0x06.toByte()
            ) {
                return i
            }
        }
        error("no EOCD")
    }

    private fun contentDigest(
        sections: List<ByteArray>,
        sha512: Boolean,
    ): ByteArray {
        val alg = if (sha512) "SHA-512" else "SHA-256"
        val md = MessageDigest.getInstance(alg)
        val chunks = ArrayList<ByteArray>()
        for (s in sections) {
            var o = 0
            while (o < s.size) {
                val n = minOf(1 shl 20, s.size - o)
                md.update(0xa5.toByte())
                md.update(le32(n))
                md.update(s, o, n)
                chunks += md.digest()
                o += n
            }
        }
        md.update(0x5a.toByte())
        md.update(le32(chunks.size))
        chunks.forEach(md::update)
        return md.digest()
    }

    private fun signBytes(
        k: Key,
        algo: Algo,
        data: ByteArray,
    ): ByteArray {
        val s = Signature.getInstance(algo.jca)
        if (algo == Algo.RSA_PSS_SHA256) s.setParameter(PSSParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, 32, 1))
        s.initSign(k.priv)
        s.update(data)
        return s.sign()
    }

    /** [scheme] is 2 or 3. Each signer is (key, algorithm, fault). */
    fun sign(
        zip: ByteArray,
        scheme: Int,
        signers: List<Triple<Key, Algo, Fault>>,
        /** Put a first signing-block pair with the same id that does not verify, before the real one. */
        leadingInvalidPair: Boolean = false,
    ): ByteArray {
        val eocd = eocdOffset(zip)
        val cdOffset = ByteBuffer.wrap(zip, eocd + 16, 4).order(ByteOrder.LITTLE_ENDIAN).int
        val entries = zip.copyOfRange(0, cdOffset)
        val cd = zip.copyOfRange(cdOffset, eocd)
        val tail = zip.copyOfRange(eocd, zip.size) // EOCD, offset field still points where the block will start
        val signerBlobs =
            signers.map { (key, algo, fault) ->
                val digest =
                    contentDigest(listOf(entries, cd, tail), algo.sha512).also {
                        if (fault.wrongDigest) {
                            it[0] =
                                (it[0].toInt() xor 1).toByte()
                        }
                    }
                val digests = seq(listOf(le32(algo.id) + lp(digest)))
                val certKey = fault.certOf?.let { key(it) } ?: key
                val certs = seq(listOf(certKey.cert.encoded))
                val attrs = lp(ByteArray(0))
                val signedData =
                    if (scheme ==
                        3
                    ) {
                        lp(digests + certs + le32(1) + le32(Int.MAX_VALUE) + attrs)
                    } else {
                        lp(digests + certs + attrs)
                    }
                val sd = signedData.copyOfRange(4, signedData.size)
                var sig = signBytes(key, algo, sd)
                if (fault.flipSignature) sig[sig.size / 2] = (sig[sig.size / 2].toInt() xor 1).toByte()
                val sigs = seq(listOf(le32(fault.algoId ?: algo.id) + lp(sig)))
                val pub = lp((fault.publicKeyOf?.let { key(it) } ?: key).cert.publicKey.encoded)
                if (scheme == 3) signedData + le32(1) + le32(Int.MAX_VALUE) + sigs + pub else signedData + sigs + pub
            }
        val value = lp(signerBlobs.fold(ByteArray(0)) { acc, b -> acc + lp(b) })
        val id = if (scheme == 3) 0xf05368c0.toInt() else 0x7109871a
        var pair = le64((4 + value.size).toLong()) + le32(id) + value
        if (leadingInvalidPair) {
            val bad = ByteArray(value.size) { value[it] }
            bad[bad.size / 2] = (bad[bad.size / 2].toInt() xor 0x55).toByte()
            pair = le64((4 + bad.size).toLong()) + le32(id) + bad + pair
        }
        val sizeOfBlock = (pair.size + 8 + 16).toLong()
        val block = le64(sizeOfBlock) + pair + le64(sizeOfBlock) + "APK Sig Block 42".toByteArray()
        val newTail = tail.copyOf()
        ByteBuffer.wrap(newTail, 16, 4).order(ByteOrder.LITTLE_ENDIAN).putInt(cdOffset + block.size)
        return entries + block + cd + newTail
    }
}
