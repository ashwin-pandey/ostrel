package dev.local.ostrel.x7q4m2.ext

import android.annotation.SuppressLint
import android.app.Application
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import okhttp3.Cookie
import okhttp3.HttpUrl
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Passes a Cloudflare browser check the way a person would: a hidden browser opens the address, runs the check's script, and once the
 * clearance cookie is there the cookies are handed to the extension's client, which repeats its request.
 *
 * The hidden browser may only load https pages of the site itself and of the challenge provider, so a page cannot use it to reach
 * anything else. One solve at a time; a site that was solved a moment ago is not solved again at once.
 */
class ChallengeSolver(private val app: Application) {
    private val main = Handler(Looper.getMainLooper())
    private val lock = Any()
    private val recent = HashMap<String, Long>()

    /** Blocks until the check is passed (true) or [timeoutMs] runs out (false). Never call it on the main thread. */
    fun solve(url: HttpUrl, timeoutMs: Long = 40_000): Boolean {
        check(Looper.myLooper() != Looper.getMainLooper()) { "solve must not run on the main thread" }
        synchronized(lock) {
            val host = url.host
            val done = CountDownLatch(1)
            val ok = AtomicBoolean(false)
            val finished = AtomicBoolean(false)
            var web: WebView? = null
            val finish = { passed: Boolean ->
                if (finished.compareAndSet(false, true)) {
                    ok.set(passed)
                    main.post { try { web?.stopLoading(); web?.destroy() } catch (_: Throwable) {} ; web = null }
                    done.countDown()
                }
            }
            main.post {
                try {
                    val w = createWebView(url, finish)
                    web = w
                    w.loadUrl(url.toString())
                    poll(w, url, finish, System.currentTimeMillis() + timeoutMs)
                } catch (e: Throwable) {
                    finish(false)
                }
            }
            val ended = done.await(timeoutMs + 3_000, TimeUnit.MILLISECONDS)
            if (!ended) finish(false)
            if (ok.get()) recent[host] = System.currentTimeMillis()
            return ok.get()
        }
    }

    /** True when this host was solved so recently that a new challenge means the solve did not hold. */
    fun solvedJustNow(host: String): Boolean = (recent[host] ?: 0L) > System.currentTimeMillis() - 5_000

    private fun allowedHost(host: String, site: String): Boolean =
        host == site || host.endsWith(".$site") || host == "challenges.cloudflare.com" || host.endsWith(".cloudflare.com")

    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView(url: HttpUrl, finish: (Boolean) -> Unit): WebView {
        val site = url.host
        val w = WebView(app)
        w.settings.javaScriptEnabled = true
        w.settings.domStorageEnabled = true
        w.settings.userAgentString = ExtNet.USER_AGENT
        w.settings.allowFileAccess = false
        w.settings.allowContentAccess = false
        CookieManager.getInstance().setAcceptCookie(true)
        w.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                return !(u.scheme == "https" && allowedHost(u.host ?: "", site))
            }

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val u = request.url
                if (u.scheme != "https" || !allowedHost(u.host ?: "", site)) {
                    return WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), java.io.ByteArrayInputStream(ByteArray(0)))
                }
                return null
            }

            override fun onPageStarted(view: WebView, u: String, favicon: Bitmap?) {}
        }
        return w
    }

    /** Looks every half second for the clearance cookie, or for a page that is no longer the check. */
    private fun poll(w: WebView, url: HttpUrl, finish: (Boolean) -> Unit, deadline: Long) {
        main.postDelayed({
            val cookies = CookieManager.getInstance().getCookie(url.toString()) ?: ""
            val title = w.title ?: ""
            val passed = cookies.contains("cf_clearance") || (title.isNotEmpty() && !title.contains("Just a moment", true) && !title.contains("Attention Required", true) && w.progress == 100 && cookies.isNotEmpty())
            when {
                passed -> {
                    storeCookies(url, cookies)
                    finish(true)
                }
                System.currentTimeMillis() > deadline -> finish(false)
                else -> poll(w, url, finish, deadline)
            }
        }, 500)
    }

    private fun storeCookies(url: HttpUrl, header: String) {
        val parsed = header.split(";").mapNotNull { Cookie.parse(url, it.trim() + "; Path=/; Max-Age=86400") }
        if (parsed.isNotEmpty()) ExtNet.cookieJar.saveFromResponse(url, parsed)
    }
}
