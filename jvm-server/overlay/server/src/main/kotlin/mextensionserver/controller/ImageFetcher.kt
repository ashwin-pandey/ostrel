package mextensionserver.controller

import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.IOException
import java.util.UUID

/** Fetches one image through a client (the extension's own, so its interceptors run) into a file of the shared folder. */
object ImageFetcher {
    class Fetched(
        val file: File,
        val mime: String,
    )

    const val DEFAULT_MAX_BYTES = 64L * 1024 * 1024
    private const val ATTEMPTS = 2

    private fun isTransient(code: Int) = code == 408 || code == 425 || code == 429 || code == 500 || code in 502..504 || code in 520..527

    fun fetch(
        client: OkHttpClient,
        request: Request,
        ioDir: File,
        maxBytes: Long = DEFAULT_MAX_BYTES,
    ): Fetched {
        ioDir.mkdirs()
        var attempt = 0
        while (true) {
            attempt++
            val response = client.newCall(request).execute()
            if (!response.isSuccessful) {
                val code = response.code
                response.close()
                if (isTransient(code) && attempt < ATTEMPTS) continue
                throw IOException("image request failed with HTTP $code")
            }
            val file = File(ioDir, "img-${UUID.randomUUID()}.bin")
            try {
                response.use { r ->
                    val body = r.body
                    var written = 0L
                    file.outputStream().use { out ->
                        val src = body.source()
                        val buf = ByteArray(16 * 1024)
                        while (true) {
                            val n = src.read(buf)
                            if (n < 0) break
                            written += n
                            if (written > maxBytes) throw IOException("the image is larger than $maxBytes bytes")
                            out.write(buf, 0, n)
                        }
                    }
                    return Fetched(file, body.contentType()?.toString() ?: "application/octet-stream")
                }
            } catch (e: Throwable) {
                file.delete()
                throw e
            }
        }
    }
}
