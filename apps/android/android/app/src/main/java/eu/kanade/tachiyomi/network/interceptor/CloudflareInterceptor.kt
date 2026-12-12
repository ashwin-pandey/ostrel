package eu.kanade.tachiyomi.network.interceptor

import okhttp3.Interceptor
import okhttp3.Response
import java.io.IOException

/** Raised when a site answers with a bot-protection page instead of its content. */
class CloudflareChallengeException : IOException("The site asks for a browser check (Cloudflare) that could not be passed")

/**
 * Where a bot-protection challenge is recognised. Extensions look for this interceptor in the client by name, so it has to be
 * there. A challenge is a 403 or 503 that says so in its headers or its page; it is reported as an ordinary failure.
 */
class CloudflareInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val response = chain.proceed(chain.request())
        if (!isChallenge(response)) return response
        val solver = dev.local.ostrel.x7q4m2.ext.ExtNet.solver
        val request = chain.request()
        // Only a page load can be solved in a browser; a site that was solved a moment ago and still asks has not accepted it.
        if (solver == null || request.method != "GET" || solver.solvedJustNow(request.url.host)) {
            response.close()
            throw CloudflareChallengeException()
        }
        response.close()
        if (!solver.solve(request.url)) throw CloudflareChallengeException()
        val retry = chain.proceed(request)
        if (isChallenge(retry)) {
            retry.close()
            throw CloudflareChallengeException()
        }
        return retry
    }

    private fun isChallenge(response: Response): Boolean {
        if (response.code != 403 && response.code != 503) return false
        val mitigated = response.header("cf-mitigated").equals("challenge", ignoreCase = true)
        val cloudflare = response.header("Server")?.contains("cloudflare", ignoreCase = true) == true
        if (!mitigated && !cloudflare) return false
        if (!mitigated) {
            val peek = try { response.peekBody(64 * 1024).string() } catch (_: Exception) { "" }
            if (!(peek.contains("Just a moment") || peek.contains("cf-chl") || peek.contains("challenge-platform"))) return false
        }
        return true
    }
}
