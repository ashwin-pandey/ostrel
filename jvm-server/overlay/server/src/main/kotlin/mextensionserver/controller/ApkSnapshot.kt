package mextensionserver.controller

import java.io.File
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions
import java.security.MessageDigest

/**
 * One copy of an APK's bytes for everything that is decided about it (S-05). The file in the shared folder is read once;
 * the signature and package are verified on a private copy written from those very bytes, and the same bytes are what
 * gets loaded. The copy lives in a folder outside the shared one with a random name and owner-only permissions, is
 * checked again after the inspection (a copy that changed is refused) and is deleted afterwards.
 *
 * Code in the same process can still reach the copy (the extension trust limit, D-1); this closes the window that
 * existed in the shared folder, where the file was named by the host and re-read by path.
 */
object ApkSnapshot {
    fun <T> inspecting(
        bytes: ByteArray,
        privateDir: File,
        inspect: (File) -> T,
    ): T {
        privateDir.mkdirs()
        runCatching { Files.setPosixFilePermissions(privateDir.toPath(), PosixFilePermissions.fromString("rwx------")) }
        val copy = Files.createTempFile(privateDir.toPath(), "apk-", ".bin").toFile()
        try {
            copy.writeBytes(bytes)
            val result = inspect(copy)
            if (!MessageDigest.isEqual(sha(copy.readBytes()), sha(bytes))) throw ApkInspector.Rejected("the APK changed while it was being checked")
            return result
        } finally {
            copy.delete()
        }
    }

    private fun sha(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b)
}
