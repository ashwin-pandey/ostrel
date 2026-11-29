package mextensionserver.net

import okhttp3.Interceptor
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** What the host's web view made of a challenge: solved (the clearance cookie is in the core jar) or not. */
class SolveOutcome(
    val ok: Boolean,
    val code: String? = null,
)

/** Sends `web.open` and waits for the answer; implemented by the socket. Throws [InterruptedException] when the call is given up on. */
interface WebTransport {
    /** Stops (or starts again) the clock of a call that is waiting for the host's web view: that is not the extension's time. */
    fun holdClock(
        callId: String,
        hold: Boolean,
    )

    fun solve(
        callId: String,
        sourceKey: String?,
        pkg: String,
        url: String,
        userAgent: String,
        timeoutMs: Long,
    ): SolveOutcome
}

/** The site asked for a browser check and it could not be completed: the host shows this to the user (error code `challenge`). */
class ChallengeException : IOException(MESSAGE) {
    companion object {
        const val MESSAGE = "the site asked for a browser check that could not be completed"
    }
}

/** One solve per host at a time (a second request for the same host waits for it), at most two solves per call. */
object ChallengeSolver {
    private const val MAX_SOLVES_PER_CALL = 2
    private const val MAX_SOLVE_MS = 120_000L
    private val inFlight = ConcurrentHashMap<String, CompletableFuture<SolveOutcome>>()
    private val attempts = ConcurrentHashMap<String, AtomicInteger>()

    /** The call ended: forget its count. */
    fun finish(callId: String) {
        attempts.remove(callId)
    }

    /** Null when this call has used its solves up. */
    fun solve(
        web: WebTransport,
        ctx: CallContext.Ctx,
        url: String,
        host: String,
        userAgent: String,
    ): SolveOutcome? {
        var owner = false
        val future =
            inFlight.computeIfAbsent(host) {
                owner = true
                CompletableFuture()
            }
        val remainingMs = (ctx.deadlineNanos - System.nanoTime()) / 1_000_000
        if (remainingMs <= 0) {
            if (owner) inFlight.remove(host, future).also { future.complete(SolveOutcome(false, "timeout")) }
            return SolveOutcome(false, "timeout")
        }
        // Waiting for the web view, one's own or another call's, is not the extension's time (the host's clock for the
        // call stops the same way); a solve has its own cap, not what is left of the call.
        web.holdClock(ctx.callId, true)
        try {
            return solveHeld(web, ctx, url, host, userAgent, owner, future)
        } finally {
            web.holdClock(ctx.callId, false)
        }
    }

    private fun solveHeld(
        web: WebTransport,
        ctx: CallContext.Ctx,
        url: String,
        host: String,
        userAgent: String,
        owner: Boolean,
        future: CompletableFuture<SolveOutcome>,
    ): SolveOutcome? {
        if (!owner) {
            // someone else is solving this host: share their answer
            return try {
                future.get(MAX_SOLVE_MS + 5_000, TimeUnit.MILLISECONDS)
            } catch (_: java.util.concurrent.TimeoutException) {
                SolveOutcome(false, "timeout")
            } catch (_: java.util.concurrent.ExecutionException) {
                SolveOutcome(false, "internal")
            }
        }
        try {
            if (attempts.computeIfAbsent(ctx.callId) { AtomicInteger() }.incrementAndGet() > MAX_SOLVES_PER_CALL) {
                future.complete(SolveOutcome(false, "busy"))
                return null
            }
            val outcome = web.solve(ctx.callId, ctx.sourceKey, ctx.pkg, url, userAgent, MAX_SOLVE_MS)
            future.complete(outcome)
            return outcome
        } catch (t: Throwable) {
            future.completeExceptionally(t)
            throw t
        } finally {
            inFlight.remove(host, future)
        }
    }
}

/**
 * The extension-facing client's answer to a bot-protection challenge, the way the reference app's `cloudflareClient` does it: when
 * a response is a challenge it is closed, the host's web view solves it (the clearance cookie goes into the core jar,
 * which the gateway attaches), and the same request is sent once more. The host's User-Agent is used for the retry and
 * remembered for the host, because the cookie only works with the User-Agent that earned it.
 */
class ChallengeInterceptor(
    private val setSolvedUserAgent: (host: String, userAgent: String) -> Unit,
) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        var request = chain.request()
        var response = chain.proceed(request)
        while (true) {
            if (!isChallenge(response)) return response
            val web = LoopbackNet.web ?: return response
            val ctx = CallContext.resolve() ?: return response
            response.close()
            val host = request.url.host
            val userAgent = LoopbackNet.userAgent ?: request.header("User-Agent") ?: throw ChallengeException()
            val outcome = ChallengeSolver.solve(web, ctx, request.url.toString(), host, userAgent)
            if (outcome == null || !outcome.ok) throw ChallengeException()
            setSolvedUserAgent(host, userAgent)
            request = request.newBuilder().header("User-Agent", userAgent).build()
            response = chain.proceed(request)
        }
    }

    private fun isChallenge(response: Response): Boolean {
        if (response.code != 403 && response.code != 503) return false
        if (response.header("cf-mitigated").equals("challenge", ignoreCase = true)) return true
        if (response.header("Server")?.contains("cloudflare", ignoreCase = true) != true) return false
        val page = runCatching { response.peekBody(PEEK_BYTES).string() }.getOrDefault("")
        return MARKERS.any { page.contains(it, ignoreCase = true) }
    }

    private companion object {
        const val PEEK_BYTES = 64L * 1024
        val MARKERS = listOf("Just a moment", "cf-chl", "_cf_chl_opt", "challenge-platform", "cf_chl_")
    }
}
