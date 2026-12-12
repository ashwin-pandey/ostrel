package eu.kanade.tachiyomi.network

import android.content.Context
import dev.local.ostrel.x7q4m2.ext.ExtNet
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

/**
 * What extensions ask for their HTTP client. The client's name lookups and connections go through [ExtNet], which holds the
 * app's address rules: an extension cannot reach a private address through it.
 */
open class NetworkHelper(@Suppress("unused") private val context: Context) {
    open val cookieJar: okhttp3.CookieJar = ExtNet.cookieJar

    open val client: OkHttpClient by lazy {
        ExtNet.configure(OkHttpClient.Builder())
            .cookieJar(cookieJar)
            .connectTimeout(30, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .callTimeout(120, TimeUnit.SECONDS)
            .addInterceptor(eu.kanade.tachiyomi.network.interceptor.UserAgentInterceptor(::defaultUserAgentProvider))
            .build()
    }

    @Deprecated("The regular client handles Cloudflare by default", ReplaceWith("client"))
    @Suppress("UNUSED")
    open val cloudflareClient: OkHttpClient
        get() = client

    fun defaultUserAgentProvider() = ExtNet.USER_AGENT
}
