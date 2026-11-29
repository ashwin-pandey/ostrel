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
}
