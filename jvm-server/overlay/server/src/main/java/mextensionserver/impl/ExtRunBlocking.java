package mextensionserver.impl;

import kotlin.coroutines.CoroutineContext;
import kotlin.coroutines.EmptyCoroutineContext;
import kotlin.jvm.functions.Function2;
import kotlinx.coroutines.BuildersKt;
import mextensionserver.net.CallContext;

/**
 * What an extension's calls to kotlinx `runBlocking` are turned into when its classes are converted (patch 0007): the
 * same call, with the calling thread's call context added to the coroutine's context, so that requests made by its
 * coroutines on any pool thread still belong to that call (N-02).
 */
public final class ExtRunBlocking {
    private ExtRunBlocking() {}

    public static Object runBlocking(CoroutineContext context, Function2 block) throws InterruptedException {
        return BuildersKt.runBlocking(context.plus(new CallContextElement(CallContext.INSTANCE.current())), block);
    }

    /** The compiler's form for a call that left out the context (bit 0 of the mask). */
    public static Object runBlocking$default(CoroutineContext context, Function2 block, int mask, Object marker) throws InterruptedException {
        if ((mask & 1) != 0) context = EmptyCoroutineContext.INSTANCE;
        return runBlocking(context, block);
    }
}
