package eu.kanade.tachiyomi.network.interceptor

import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import kotlin.test.Test
import kotlin.test.assertEquals

class UserAgentInterceptorTest {
    private fun seen(
        interceptor: UserAgentInterceptor,
        host: String,
        extensionUa: String?,
    ): String? {
        var ua: String? = null
        val client =
            OkHttpClient
                .Builder()
                .addInterceptor(interceptor)
                .addInterceptor { chain ->
                    ua = chain.request().header("User-Agent")
                    Response
                        .Builder()
                        .request(
                            chain.request(),
                        ).protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("")
                        .body("".toResponseBody())
                        .build()
                }.build()
        client
            .newCall(
                Request
                    .Builder()
                    .url("https://$host/x")
                    .apply { extensionUa?.let { header("User-Agent", it) } }
                    .build(),
            ).execute()
            .close()
        return ua
    }

    @Test
    fun `a request with no User-Agent gets the default`() =
        assertEquals(
            "Host/1.0",
            seen(
                UserAgentInterceptor { _: okhttp3.HttpUrl ->
                    "Host/1.0"
                },
                "a.example.invalid",
                null,
            ),
        )

    @Test
    fun `a User-Agent the extension set wins over the default`() =
        assertEquals(
            "Ext/2.0",
            seen(
                UserAgentInterceptor { _: okhttp3.HttpUrl ->
                    "Host/1.0"
                },
                "a.example.invalid",
                "Ext/2.0",
            ),
        )

    @Test
    fun `a host whose challenge was solved keeps the solver's User-Agent even over the extension's`() {
        val i =
            UserAgentInterceptor(forced = { url ->
                if (url.host ==
                    "solved.example.invalid"
                ) {
                    "Solver/3.0"
                } else {
                    null
                }
            }, userAgentProvider = { _ -> "Host/1.0" })
        assertEquals("Solver/3.0", seen(i, "solved.example.invalid", "Ext/2.0"))
        assertEquals("Ext/2.0", seen(i, "other.example.invalid", "Ext/2.0"))
        assertEquals("Host/1.0", seen(i, "other.example.invalid", null))
    }

    @Test
    fun `an empty default sets nothing`() =
        assertEquals(
            null,
            seen(
                UserAgentInterceptor { _: okhttp3.HttpUrl ->
                    "  "
                },
                "a.example.invalid",
                null,
            ),
        )
}
