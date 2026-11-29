package mextensionserver.controller

/**
 * Which step an `apk.load` is in, so a timeout can say what it was waiting for and the host can show a plain line
 * while a slow load runs. The load's thread sets it (the loader calls [step] when it moves on); the socket's timer
 * and the timeout message only read it.
 */
class LoadProgress {
    @Volatile
    var name: String = "reading"
        private set

    @Volatile
    private var startedNanos = System.nanoTime()

    fun elapsedMs(): Long = (System.nanoTime() - startedNanos) / 1_000_000

    /** Moves to [next] and runs the loader's own hook, if any. */
    fun move(next: String) {
        name = next
    }

    /** What a timeout says, in plain words. */
    fun timeoutMessage(): String =
        when (name) {
            "reading" -> "reading the package file timed out"
            "checking" -> "checking the package timed out"
            "converting" -> "converting the package timed out"
            else -> "starting the package timed out"
        }

    companion object {
        private val current = ThreadLocal<LoadProgress?>()

        /** Runs [work] with this progress as the one [step] reports to on this thread. */
        fun <T> with(
            progress: LoadProgress,
            work: () -> T,
        ): T {
            val before = current.get()
            current.set(progress)
            try {
                return work()
            } finally {
                current.set(before)
            }
        }

        /** Called by the loader on the load's thread: "converting" or "starting". No effect outside a load. */
        @JvmStatic
        fun step(name: String) {
            current.get()?.move(name)
        }
    }
}
