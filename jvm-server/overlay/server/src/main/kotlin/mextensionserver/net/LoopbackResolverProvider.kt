package mextensionserver.net

import java.net.InetAddress
import java.net.spi.InetAddressResolver
import java.net.spi.InetAddressResolverProvider
import java.util.stream.Stream

/**
 * In the embedded jar no name is ever looked up on the device. An extension may hand OkHttp its own `Dns.SYSTEM`
 * (the `dns` the client installs is then replaced), and that goes to the JDK's resolver; this provider answers it with
 * the same loopback token the client's own `dns` gives, so the request still goes to the host, which resolves the name
 * under its own address policy. Outside loopback-only mode (tests, a desktop run) the system resolver is used.
 */
class LoopbackResolverProvider : InetAddressResolverProvider() {
    override fun get(configuration: Configuration): InetAddressResolver {
        noNameCache()
        val builtin = configuration.builtinResolver()
        return object : InetAddressResolver {
            override fun lookupByName(
                host: String,
                policy: InetAddressResolver.LookupPolicy,
            ): Stream<InetAddress> {
                if (!LoopbackNet.loopbackOnly || host.equals("localhost", ignoreCase = true)) return builtin.lookupByName(host, policy)
                return Stream.of(InetAddress.getByAddress(host, ContextTokens.issue(CallContext.resolve())))
            }

            override fun lookupByAddress(addr: ByteArray): String = builtin.lookupByAddress(addr)
        }
    }

    override fun name(): String = "ostrel-loopback"

    companion object {
        /**
         * Fails when the JVM still caches names (it must be started with -Dsun.net.inetaddr.ttl=0 and
         * -Dsun.net.inetaddr.negative.ttl=0, because the cache is read once): two calls looking up one name must get
         * their own tokens, and a lookup with no call must not poison a later one.
         */
        fun verifyNoNameCache() {
            val name = "probe-${System.nanoTime()}.example.invalid"
            val soon = System.nanoTime() + 60_000_000_000L
            if (runCatching { java.net.InetAddress.getAllByName(name) }.isSuccess) throw IllegalStateException("a lookup with no call was answered")
            val a = CallContext.with(CallContext.Ctx("probe-a", soon)) { java.net.InetAddress.getAllByName(name)[0].address }
            val b = CallContext.with(CallContext.Ctx("probe-b", soon)) { java.net.InetAddress.getAllByName(name)[0].address }
            check(!a.contentEquals(b)) { "the JVM caches host names: start it with -Dsun.net.inetaddr.ttl=0 -Dsun.net.inetaddr.negative.ttl=0" }
        }

        /**
         * The JDK caches name lookups, failures included, for seconds. An answer here is a token for one call, and a
         * failure here means "no call": neither may be handed to a later lookup of the same name.
         */
        fun noNameCache() {
            java.security.Security.setProperty("networkaddress.cache.ttl", "0")
            java.security.Security.setProperty("networkaddress.cache.negative.ttl", "0")
        }
    }
}
