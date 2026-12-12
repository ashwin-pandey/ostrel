package eu.kanade.tachiyomi.util

import kotlinx.coroutines.suspendCancellableCoroutine
import rx.Observable
import rx.Subscriber
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Waits for the one value of an observable. Kept in the shape the extensions were compiled against. */
suspend fun <T> Observable<T>.awaitSingle(): T = suspendCancellableCoroutine { cont ->
    val sub = single().subscribe(object : Subscriber<T>() {
        override fun onNext(t: T) = cont.resume(t)
        override fun onError(e: Throwable) {
            if (cont.isActive) cont.resumeWithException(e)
        }
        override fun onCompleted() {}
    })
    cont.invokeOnCancellation { sub.unsubscribe() }
}
