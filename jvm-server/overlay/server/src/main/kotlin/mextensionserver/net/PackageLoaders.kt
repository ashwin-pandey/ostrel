package mextensionserver.net

import java.util.Collections
import java.util.WeakHashMap

/**
 * Which package each extension class loader belongs to. A class's loader tells the truth about where code came from, so
 * a request on a thread that carries no call can still be tied to the package of the extension code asking for it.
 */
object PackageLoaders {
    private val packages: MutableMap<ClassLoader, String> = Collections.synchronizedMap(WeakHashMap())

    fun register(
        loader: ClassLoader,
        pkg: String,
    ) {
        packages[loader] = pkg
    }

    /** [pick] chooses among the running calls of the package of the innermost extension class on this thread's stack. */
    fun <T> callOfCaller(pick: (String) -> T?): T? {
        if (packages.isEmpty()) return null
        val pkg =
            StackWalker.getInstance(StackWalker.Option.RETAIN_CLASS_REFERENCE).walk { frames ->
                var found: String? = null
                val it = frames.iterator()
                while (found == null && it.hasNext()) found = packages[it.next().declaringClass.classLoader]
                found
            } ?: return null
        return pick(pkg)
    }
}
