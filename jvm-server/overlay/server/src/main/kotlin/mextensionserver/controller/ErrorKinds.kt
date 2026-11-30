package mextensionserver.controller

import eu.kanade.tachiyomi.network.HttpException
import mextensionserver.impl.MExtensionServerLoader

/** What kind of failure a call hit, in the terms the host maps to its own error codes. */
object ErrorKinds {
    data class Classified(
        val kind: String,
        val message: String,
    )

    const val UNEXPECTED_PAGE_MESSAGE =
        "unexpected page: the site returned something this source cannot read (blocked, a challenge page or a changed layout)"

    /** Frames that only carry the throw (the JDK's null checks, Kotlin intrinsics): the caller is who matters. */
    private val helperPrefixes = listOf("java.", "javax.", "jdk.", "sun.", "kotlin.jvm.internal.")

    /** Code that is ours or bundled with the server. */
    private val libraryPrefixes =
        listOf("kotlin.", "kotlinx.", "okhttp3.", "okio.", "mextensionserver.", "eu.kanade.", "xyz.nulldev.")

    fun classify(error: Throwable): Classified =
        when {
            error is MExtensionServerLoader.ExtensionNotLoadedException -> Classified("not_loaded", error.message ?: "extension not loaded")
            error is mextensionserver.net.ChallengeException -> Classified("challenge", error.message ?: mextensionserver.net.ChallengeException.MESSAGE)
            error is HttpException -> Classified("net_error", error.message ?: "HTTP error ${error.code}")
            error is java.io.IOException -> Classified("net_error", error.message ?: error.javaClass.simpleName)
            error is NullPointerException && thrownInExtensionCode(error) -> Classified("unexpected_page", UNEXPECTED_PAGE_MESSAGE)
            else -> Classified("source_error", error.message ?: error.javaClass.simpleName)
        }

    /**
     * Extensions assert non-null results of page selectors (`selectFirst(...)!!`); when the page is not the one
     * the source was written for, that assertion fails inside the extension. The first frame outside the JDK and
     * the libraries we bundle tells whose code was running.
     */
    private fun thrownInExtensionCode(error: NullPointerException): Boolean {
        val owner = error.stackTrace.firstOrNull { frame -> helperPrefixes.none { frame.className.startsWith(it) } } ?: return false
        return libraryPrefixes.none { owner.className.startsWith(it) }
    }
}
