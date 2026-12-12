package dev.local.ostrel.x7q4m2.ext

/**
 * An extension may start threads of its own, and an exception that escapes one would end the whole app. This keeps such an
 * exception from doing that: when it comes from a thread other than the main one and its trace passes through code that is not
 * the app's or a library the app provides, it can only be extension code, so it is logged and dropped. Everything else goes to
 * the handler that was there before.
 */
object ExtensionThreadGuard {
    private val own = listOf(
        "java.", "javax.", "android.", "androidx.", "com.android.", "dalvik.", "libcore.", "kotlin.", "kotlinx.", "okhttp3.", "okio.",
        "org.jsoup.", "org.json.", "org.conscrypt.", "org.chromium.", "rx.", "uy.kohesive.", "dev.local.ostrel.", "com.getcapacitor.",
        "eu.kanade.tachiyomi.network.", "eu.kanade.tachiyomi.source.", "eu.kanade.tachiyomi.util.", "sun.", "jdk.",
    )
    @Volatile private var installed = false

    fun fromExtension(t: Throwable): Boolean {
        var e: Throwable? = t
        var depth = 0
        while (e != null && depth < 6) {
            if (e.stackTrace.any { f -> own.none { f.className.startsWith(it) } }) return true
            e = e.cause
            depth++
        }
        return false
    }

    fun install(report: (String) -> Unit) {
        if (installed) return
        installed = true
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            if (thread.name != "main" && fromExtension(error)) {
                report("extension thread ${thread.name} ended with ${error.javaClass.simpleName}")
            } else {
                previous?.uncaughtException(thread, error)
            }
        }
    }
}
