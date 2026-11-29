package mextensionserver.controller

import com.fasterxml.jackson.databind.JsonNode
import net.dongliu.apk.parser.ApkParsers
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.jar.JarFile

/**
 * Reads an APK without running any of its code: package, version, library version, declared Android permissions and
 * the signer. The signer is only taken from a signature that verifies, with every file covered by one signer; anything
 * else is refused (fail closed), because the host pins this value as the package's identity.
 *
 * A v2 or v3 signing block is checked by [ApkSigningBlock]; without one, the v1 (JAR) signature is checked with the
 * JDK's own verifier, which also applies the JDK's disabled-algorithm policy (an old SHA-1 signature counts as unsigned).
 */
object ApkInspector {
    class Rejected(
        message: String,
    ) : Exception(message)

    data class Inspected(
        val pkg: String,
        val versionCode: Long,
        val libVersion: Int,
        val signerSha256: String,
        val androidPermissions: List<String>,
    )

    fun inspect(apk: File): Inspected {
        val signer = verifiedSigner(apk)
        val meta =
            try {
                ApkParsers.getMetaInfo(apk)
            } catch (e: Exception) {
                throw Rejected("the manifest could not be read")
            }
        val lib = libVersionOf(meta.versionName)
        if (lib <= 0) throw Rejected("the version name has no extension library version")
        val pkg = meta.packageName.orEmpty()
        if (pkg.isEmpty()) throw Rejected("the manifest has no package name")
        return Inspected(pkg, meta.versionCode ?: 0L, lib, signer, meta.usesPermissions.orEmpty().filter { it.isNotBlank() })
    }

    /** "1.4.123" is 14, "1.5" is 15: the extension library version, as the repository index computes it. */
    fun libVersionOf(versionName: String?): Int {
        val m = Regex("^(\\d{1,3})\\.(\\d{1,3})").find(versionName ?: "") ?: return 0
        return m.groupValues[1].toInt() * 10 + m.groupValues[2].toInt()
    }

    fun toJson(info: Inspected): JsonNode {
        val o = JsonResponses.mapper.createObjectNode()
        o.put("pkg", info.pkg)
        o.put("versionCode", info.versionCode)
        o.put("libVersion", info.libVersion)
        o.put("signerSha256", info.signerSha256)
        o.putArray("androidPermissions").apply { info.androidPermissions.forEach { add(it) } }
        // Sources need the extension's code to run, which inspecting never does; the repository index lists them.
        o.putArray("sources")
        return o
    }

    /** SHA-256 (lower-case hex) of the signing certificate, if every file is covered by exactly one verified signer. */
    fun verifiedSigner(apk: File): String {
        // A v2 or v3 block decides if there is one; a bad block is never excused by a v1 signature beside it.
        ApkSigningBlock.verifiedSigner(apk)?.let { return it }
        val signers = HashSet<String>()
        var files = 0
        val jar =
            try {
                JarFile(apk, true)
            } catch (e: IOException) {
                throw Rejected("not a readable archive")
            } catch (e: SecurityException) {
                throw Rejected("not a readable archive")
            }
        jar.use { j ->
            try {
                for (entry in j.entries().asSequence().toList()) {
                    if (entry.isDirectory || isSignatureFile(entry.name)) continue
                    files++
                    // Reading to the end is what makes the verifier check the entry's digest.
                    try {
                        j.getInputStream(entry).use { s ->
                            val buf = ByteArray(16 * 1024)
                            while (s.read(buf) >= 0) {
                                // discard
                            }
                        }
                    } catch (e: SecurityException) {
                        throw Rejected("signature check failed for ${entry.name}")
                    }
                    val code = entry.codeSigners
                    if (code == null || code.isEmpty()) throw Rejected("unsigned file: ${entry.name}")
                    if (code.size > 1) throw Rejected("more than one signer on ${entry.name}")
                    val leaf =
                        code[0].signerCertPath.certificates.firstOrNull() ?: throw Rejected("signer without a certificate on ${entry.name}")
                    signers += sha256Hex(leaf.encoded)
                }
            } catch (e: IOException) {
                throw Rejected("the archive could not be read")
            } catch (e: SecurityException) {
                throw Rejected("signature check failed")
            }
        }
        if (files == 0) throw Rejected("the archive has no files")
        if (signers.size > 1) throw Rejected("more than one signer across the files")
        return signers.single()
    }

    /** MANIFEST.MF and the signature files directly in META-INF are not signed themselves; everything else must be. */
    private fun isSignatureFile(name: String): Boolean {
        if (!name.startsWith("META-INF/") || name.indexOf('/', "META-INF/".length) >= 0) return false
        val base = name.substring("META-INF/".length).uppercase()
        return base == "MANIFEST.MF" ||
            base.endsWith(".SF") ||
            base.endsWith(".RSA") ||
            base.endsWith(".DSA") ||
            base.endsWith(".EC") ||
            base.startsWith("SIG-")
    }

    private fun sha256Hex(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }
}
