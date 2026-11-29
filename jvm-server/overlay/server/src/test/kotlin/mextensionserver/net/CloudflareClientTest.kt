package mextensionserver.net

import eu.kanade.tachiyomi.App
import eu.kanade.tachiyomi.network.NetworkHelper
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** `network.cloudflareClient` answers challenges, `network.client` stays plain (as in Mihon and Komikku). */
class CloudflareClientTest {
    @Test
    fun `only the cloudflare client has the challenge interceptor`() {
        val network = NetworkHelper(App())
        assertTrue(network.cloudflareClient.interceptors.any { it is ChallengeInterceptor })
        assertFalse(network.client.interceptors.any { it is ChallengeInterceptor })
    }
}
