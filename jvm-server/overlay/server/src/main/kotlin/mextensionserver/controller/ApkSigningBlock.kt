package mextensionserver.controller

import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.GeneralSecurityException
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.security.spec.MGF1ParameterSpec
import java.security.spec.PSSParameterSpec
import java.security.spec.X509EncodedKeySpec

/**
 * APK Signature Scheme v2 and v3. The signer is only reported when the block parses strictly, exactly one signer is in
 * it, its signature verifies, its key belongs to its certificate, and the content digest it signed equals the digest
 * recomputed from the archive. Written from the published format description.
 */
object ApkSigningBlock {
    private const val V2_ID = 0x7109871a
    private val V3_ID = 0xf05368c0.toInt()
    private const val V31_ID = 0x1b93ad61
    private val MAGIC = "APK Sig Block 42".toByteArray(Charsets.ISO_8859_1)
    private const val MAX_BLOCK = 32L * 1024 * 1024
    private const val CHUNK = 1 shl 20

    private class Algo(
        val id: Int,
        val sha512: Boolean,
        val keyAlgorithm: String,
        val jca: String,
        val pss: Boolean = false,
    )

    private val algos =
        listOf(
            Algo(0x0101, false, "RSA", "RSASSA-PSS", pss = true),
            Algo(0x0102, true, "RSA", "RSASSA-PSS", pss = true),
            Algo(0x0103, false, "RSA", "SHA256withRSA"),
            Algo(0x0104, true, "RSA", "SHA512withRSA"),
            Algo(0x0201, false, "EC", "SHA256withECDSA"),
            Algo(0x0202, true, "EC", "SHA512withECDSA"),
            Algo(0x0301, false, "DSA", "SHA256withDSA"),
        ).associateBy { it.id }

    /** Where the pieces of the archive are, as the digest needs them. */
    private class Layout(
        val blockStart: Long,
        val cdOffset: Long,
        val eocdPos: Long,
        val length: Long,
    )

    /** The signer's certificate hash if a v2 or v3 block exists and verifies; null if there is none; [ApkInspector.Rejected] if it is bad. */
    fun verifiedSigner(apk: File): String? {
        try {
            RandomAccessFile(apk, "r").use { raf -> return verify(raf) }
        } catch (e: ApkInspector.Rejected) {
            throw e
        } catch (e: IOException) {
            throw ApkInspector.Rejected("the archive could not be read")
        } catch (e: GeneralSecurityException) {
            throw ApkInspector.Rejected("the signature could not be checked")
        } catch (e: RuntimeException) {
            throw ApkInspector.Rejected("malformed signing block")
        }
    }

    private fun bad(message: String): Nothing = throw ApkInspector.Rejected(message)

    private fun verify(raf: RandomAccessFile): String? {
        val length = raf.length()
        if (length < 22) return null
        // ---- end of central directory (the archive may end with a comment)
        val tailLen = minOf(length, 22L + 65535).toInt()
        val tail = ByteArray(tailLen)
        raf.seek(length - tailLen)
        raf.readFully(tail)
        var eocdAt = -1
        for (i in tailLen - 22 downTo 0) {
            if (tail[i] == 0x50.toByte() && tail[i + 1] == 0x4b.toByte() && tail[i + 2] == 0x05.toByte() && tail[i + 3] == 0x06.toByte()) {
                val comment = (tail[i + 20].toInt() and 0xff) or ((tail[i + 21].toInt() and 0xff) shl 8)
                if (i + 22 + comment == tailLen) {
                    eocdAt = i
                    break
                }
            }
        }
        if (eocdAt < 0) return null
        val eocdPos = length - tailLen + eocdAt
        val cdOffset =
            ByteBuffer
                .wrap(tail)
                .order(ByteOrder.LITTLE_ENDIAN)
                .getInt(eocdAt + 16)
                .toLong() and 0xFFFFFFFFL
        if (cdOffset == 0xFFFFFFFFL || cdOffset < 32 || cdOffset > eocdPos) return null
        // ---- the signing block sits right before the central directory
        val footer = ByteArray(24)
        raf.seek(cdOffset - 24)
        raf.readFully(footer)
        if (!footer.copyOfRange(8, 24).contentEquals(MAGIC)) return null
        val sizeOfBlock = ByteBuffer.wrap(footer).order(ByteOrder.LITTLE_ENDIAN).getLong(0)
        if (sizeOfBlock < 24 || sizeOfBlock > MAX_BLOCK || cdOffset - sizeOfBlock - 8 < 0) bad("malformed signing block")
        val blockStart = cdOffset - sizeOfBlock - 8
        val whole = ByteArray((sizeOfBlock + 8).toInt())
        raf.seek(blockStart)
        raf.readFully(whole)
        val wb = ByteBuffer.wrap(whole).order(ByteOrder.LITTLE_ENDIAN)
        if (wb.getLong(0) != sizeOfBlock) bad("malformed signing block")
        val pb = ByteBuffer.wrap(whole, 8, (sizeOfBlock - 24).toInt()).slice().order(ByteOrder.LITTLE_ENDIAN)
        val values = HashMap<Int, ByteBuffer>()
        while (pb.hasRemaining()) {
            if (pb.remaining() < 12) bad("malformed signing block")
            val len = pb.long
            if (len < 4 || len > pb.remaining()) bad("malformed signing block")
            val id = pb.int
            val n = (len - 4).toInt()
            // the first pair with an id is the one that counts, as on Android; a later one never replaces it (Q-01)
            values.putIfAbsent(id, pb.slice().order(ByteOrder.LITTLE_ENDIAN).also { it.limit(n) })
            pb.position(pb.position() + n)
        }
        val v3 = values.containsKey(V3_ID) || values.containsKey(V31_ID)
        val block = values[V3_ID] ?: values[V31_ID] ?: values[V2_ID] ?: return null
        return verifyBlock(raf, block, v3, Layout(blockStart, cdOffset, eocdPos, length), tail, eocdAt)
    }

    /** A floor for the signer's key: RSA at least 2048 bits, EC at least 256 (Q-02). */
    fun requireStrongKey(key: java.security.PublicKey) {
        val bits =
            when (key) {
                is java.security.interfaces.RSAPublicKey -> key.modulus.bitLength().also { if (it < 2048) bad("the signer's RSA key is too weak ($it bits)") }
                is java.security.interfaces.ECPublicKey -> key.params.curve.field.fieldSize.also { if (it < 256) bad("the signer's EC key is too weak ($it bits)") }
                else -> 0
            }
        if (bits == 0) bad("the signer's key type is not supported")
    }

    private fun verifyBlock(
        raf: RandomAccessFile,
        block: ByteBuffer,
        v3: Boolean,
        layout: Layout,
        tail: ByteArray,
        eocdAt: Int,
    ): String {
        // ---- exactly one signer
        val signers = lp(block)
        val signer = lp(signers)
        if (signers.hasRemaining()) bad("more than one signer")
        val signedData = lp(signer)
        val signedBytes = ByteArray(signedData.remaining()).also { signedData.duplicate().get(it) }
        var minSdk = 0
        var maxSdk = 0
        if (v3) {
            minSdk = signer.int
            maxSdk = signer.int
        }
        val signatures = lp(signer)
        val publicKey = ByteArray(0).let { _ -> lp(signer).let { b -> ByteArray(b.remaining()).also { b.get(it) } } }
        // ---- signed data: digests, certificates, (v3: sdk range), attributes
        val digests = lp(signedData)
        val certs = lp(signedData)
        if (v3) {
            if (signedData.int != minSdk || signedData.int != maxSdk) bad("the sdk range differs between the signer and its signed data")
        }
        val digestFor = HashMap<Int, ByteArray>()
        while (digests.hasRemaining()) {
            val d = lp(digests)
            val id = d.int
            digestFor[id] = lp(d).let { b -> ByteArray(b.remaining()).also { b.get(it) } }
        }
        val certList = ArrayList<ByteArray>()
        while (certs.hasRemaining()) certList += lp(certs).let { b -> ByteArray(b.remaining()).also { b.get(it) } }
        if (certList.isEmpty()) bad("the signer has no certificate")
        val cert = CertificateFactory.getInstance("X.509").generateCertificate(certList[0].inputStream()) as X509Certificate
        if (!cert.publicKey.encoded.contentEquals(publicKey)) bad("the public key does not match the certificate")
        requireStrongKey(cert.publicKey)
        // ---- every signature we understand must verify; at least one must exist; its digest must match the archive
        var verified = 0
        val computed = HashMap<Boolean, ByteArray>()
        while (signatures.hasRemaining()) {
            val s = lp(signatures)
            val algo = algos[s.int] ?: continue
            val sig = lp(s).let { b -> ByteArray(b.remaining()).also { b.get(it) } }
            val key = KeyFactory.getInstance(algo.keyAlgorithm).generatePublic(X509EncodedKeySpec(publicKey))
            val v = Signature.getInstance(algo.jca)
            if (algo.pss) {
                val name = if (algo.sha512) "SHA-512" else "SHA-256"
                v.setParameter(
                    PSSParameterSpec(
                        name,
                        "MGF1",
                        if (algo.sha512) MGF1ParameterSpec.SHA512 else MGF1ParameterSpec.SHA256,
                        if (algo.sha512) 64 else 32,
                        1,
                    ),
                )
            }
            v.initVerify(key)
            v.update(signedBytes)
            if (!v.verify(sig)) bad("the signature does not verify")
            val signed = digestFor[algo.id] ?: bad("the signature has no digest for its algorithm")
            val actual = computed.getOrPut(algo.sha512) { contentDigest(raf, layout, tail, eocdAt, algo.sha512) }
            if (!MessageDigest.isEqual(signed, actual)) bad("the content digest does not match the archive")
            verified++
        }
        if (verified == 0) bad("no supported signature algorithm")
        return MessageDigest.getInstance("SHA-256").digest(cert.encoded).joinToString("") { "%02x".format(it) }
    }

    /** The chunked digest of the archive without its signing block, with the central directory offset pointing at the block's start. */
    private fun contentDigest(
        raf: RandomAccessFile,
        layout: Layout,
        tail: ByteArray,
        eocdAt: Int,
        sha512: Boolean,
    ): ByteArray {
        val md = MessageDigest.getInstance(if (sha512) "SHA-512" else "SHA-256")
        val chunkDigests = ArrayList<ByteArray>()
        val buf = ByteArray(CHUNK)

        fun chunk(
            data: ByteArray,
            len: Int,
        ) {
            md.update(0xa5.toByte())
            md.update(le32(len))
            md.update(data, 0, len)
            chunkDigests += md.digest()
        }

        fun section(
            from: Long,
            to: Long,
        ) {
            var pos = from
            while (pos < to) {
                val n = minOf(CHUNK.toLong(), to - pos).toInt()
                raf.seek(pos)
                raf.readFully(buf, 0, n)
                chunk(buf, n)
                pos += n
            }
        }
        section(0, layout.blockStart)
        section(layout.cdOffset, layout.eocdPos)
        val eocd = tail.copyOfRange(eocdAt, tail.size)
        ByteBuffer.wrap(eocd).order(ByteOrder.LITTLE_ENDIAN).putInt(16, layout.blockStart.toInt())
        chunk(eocd, eocd.size)
        md.update(0x5a.toByte())
        md.update(le32(chunkDigests.size))
        chunkDigests.forEach(md::update)
        return md.digest()
    }

    private fun le32(v: Int) =
        ByteBuffer
            .allocate(4)
            .order(ByteOrder.LITTLE_ENDIAN)
            .putInt(v)
            .array()

    /** A length-prefixed region: reads the 4-byte length and returns a view of the bytes after it, moving past them. */
    private fun lp(b: ByteBuffer): ByteBuffer {
        if (b.remaining() < 4) bad("malformed signing block")
        val n = b.int
        if (n < 0 || n > b.remaining()) bad("malformed signing block")
        val s = b.slice().order(ByteOrder.LITTLE_ENDIAN).also { it.limit(n) }
        b.position(b.position() + n)
        return s
    }
}
