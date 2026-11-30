package mextensionserver.net

import eu.kanade.tachiyomi.App
import eu.kanade.tachiyomi.network.NetworkHelper
import kotlin.test.Test
import kotlin.test.assertSame
import kotlin.test.assertTrue

/**
 * Extensions use `network.client` by default (the source API's `HttpSource.client`), and `cloudflareClient` is only an
 * older name for it, so the challenge interceptor must be on that one client.
 */
class CloudflareClientTest {
    @Test
    fun `the default client answers challenges and cloudflareClient is the same client`() {
        val network = NetworkHelper(App())
        assertTrue(network.client.interceptors.any { it is ChallengeInterceptor }, "the default client has the challenge interceptor")
        assertSame(network.client, network.cloudflareClient)
    }

    @Test
    fun `a client an extension derives from the default one keeps the challenge interceptor`() {
        val derived = NetworkHelper(App()).client.newBuilder().build()
        assertTrue(derived.interceptors.any { it is ChallengeInterceptor })
    }
}
