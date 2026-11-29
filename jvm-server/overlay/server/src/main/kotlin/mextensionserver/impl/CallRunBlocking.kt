package mextensionserver.impl

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ThreadContextElement
import mextensionserver.net.CallContext
import kotlin.coroutines.CoroutineContext

/** Puts a call's context on whatever thread a coroutine runs on, and takes it off again when the coroutine leaves the thread. */
internal class CallContextElement(
    private val ctx: CallContext.Ctx?,
) : ThreadContextElement<CallContext.Ctx?> {
    companion object Key : CoroutineContext.Key<CallContextElement>

    override val key: CoroutineContext.Key<*> get() = Key

    override fun updateThreadContext(context: CoroutineContext): CallContext.Ctx? = CallContext.current().also { CallContext.bind(ctx) }

    override fun restoreThreadContext(
        context: CoroutineContext,
        oldState: CallContext.Ctx?,
    ) = CallContext.bind(oldState)
}

/**
 * `runBlocking` for the extension host: the coroutines it runs carry the call of the thread that started it, so
 * requests made on a pool thread still belong to that call (N-02). The server's own sources use this in place of
 * kotlinx's (patch 0006 removes the import there).
 */
fun <T> runBlocking(block: suspend CoroutineScope.() -> T): T = kotlinx.coroutines.runBlocking(CallContextElement(CallContext.current()), block)
