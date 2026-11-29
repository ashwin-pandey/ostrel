package mextensionserver.net

import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.Socket
import java.net.UnknownHostException
import java.security.Principal
import java.security.cert.Certificate
import java.security.cert.X509Certificate
import javax.net.ssl.HandshakeCompletedListener
import javax.net.ssl.SSLPeerUnverifiedException
import javax.net.ssl.SSLSession
import javax.net.ssl.SSLSessionContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.X509TrustManager

/**
 * "TLS" for in-memory connections: nothing is encrypted, because the bytes never leave the process; the host does the
 * real TLS. This only lets OkHttp believe it has a secure connection to an `https` address, and marks the socket so
 * the host is asked for `https`. It refuses to make any other kind of socket.
 */
internal object PassthroughTls {
    private val suites = arrayOf("TLS_AES_128_GCM_SHA256", "TLS_AES_256_GCM_SHA384", "TLS_CHACHA20_POLY1305_SHA256")
    private val protocols = arrayOf("TLSv1.3", "TLSv1.2")

    val trustManager =
        object : X509TrustManager {
            override fun checkClientTrusted(
                chain: Array<out X509Certificate>?,
                authType: String?,
            ) {}

            override fun checkServerTrusted(
                chain: Array<out X509Certificate>?,
                authType: String?,
            ) {}

            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }

    val factory: SSLSocketFactory =
        object : SSLSocketFactory() {
            override fun getDefaultCipherSuites(): Array<String> = suites.clone()

            override fun getSupportedCipherSuites(): Array<String> = suites.clone()

            override fun createSocket(
                s: Socket,
                host: String?,
                port: Int,
                autoClose: Boolean,
            ): Socket {
                require(s is MemorySocket) { "only in-memory sockets can be secured here" }
                return PassthroughSocket(s, host ?: "")
            }

            private fun refuse(): Nothing = throw UnknownHostException("direct connections are not allowed")

            override fun createSocket(
                host: String?,
                port: Int,
            ): Socket = refuse()

            override fun createSocket(
                host: String?,
                port: Int,
                local: InetAddress?,
                localPort: Int,
            ): Socket = refuse()

            override fun createSocket(
                host: InetAddress?,
                port: Int,
            ): Socket = refuse()

            override fun createSocket(
                address: InetAddress?,
                port: Int,
                local: InetAddress?,
                localPort: Int,
            ): Socket = refuse()
        }

    private class FakeSession(
        private val host: String,
    ) : SSLSession {
        private val values = HashMap<String, Any>()

        override fun getId() = ByteArray(0)

        override fun getSessionContext(): SSLSessionContext? = null

        override fun getCreationTime() = 0L

        override fun getLastAccessedTime() = 0L

        override fun invalidate() {}

        override fun isValid() = true

        override fun putValue(
            name: String,
            value: Any,
        ) {
            values[name] = value
        }

        override fun getValue(name: String): Any? = values[name]

        override fun removeValue(name: String) {
            values.remove(name)
        }

        override fun getValueNames(): Array<String> = values.keys.toTypedArray()

        override fun getPeerCertificates(): Array<Certificate> = throw SSLPeerUnverifiedException("no certificates: in-memory connection")

        override fun getLocalCertificates(): Array<Certificate>? = null

        override fun getPeerPrincipal(): Principal = throw SSLPeerUnverifiedException("no certificates: in-memory connection")

        override fun getLocalPrincipal(): Principal? = null

        override fun getCipherSuite() = "TLS_AES_128_GCM_SHA256"

        override fun getProtocol() = "TLSv1.3"

        override fun getPeerHost() = host

        override fun getPeerPort() = 443

        override fun getPacketBufferSize() = 16 * 1024

        override fun getApplicationBufferSize() = 16 * 1024
    }

    private class PassthroughSocket(
        private val inner: MemorySocket,
        host: String,
    ) : SSLSocket() {
        private val session = FakeSession(host)

        init {
            inner.tls = true
        }

        override fun getSupportedCipherSuites(): Array<String> = suites.clone()

        override fun getEnabledCipherSuites(): Array<String> = suites.clone()

        override fun setEnabledCipherSuites(suites: Array<out String>?) {}

        override fun getSupportedProtocols(): Array<String> = protocols.clone()

        override fun getEnabledProtocols(): Array<String> = protocols.clone()

        override fun setEnabledProtocols(protocols: Array<out String>?) {}

        override fun getSession(): SSLSession = session

        override fun addHandshakeCompletedListener(listener: HandshakeCompletedListener?) {}

        override fun removeHandshakeCompletedListener(listener: HandshakeCompletedListener?) {}

        override fun startHandshake() {}

        override fun setUseClientMode(mode: Boolean) {}

        override fun getUseClientMode() = true

        override fun setNeedClientAuth(need: Boolean) {}

        override fun getNeedClientAuth() = false

        override fun setWantClientAuth(want: Boolean) {}

        override fun getWantClientAuth() = false

        override fun setEnableSessionCreation(flag: Boolean) {}

        override fun getEnableSessionCreation() = true

        override fun getApplicationProtocol(): String = ""

        override fun getHandshakeApplicationProtocol(): String = ""

        override fun getInputStream(): InputStream = inner.inputStream

        override fun getOutputStream(): OutputStream = inner.outputStream

        override fun close() = inner.close()

        override fun isClosed() = inner.isClosed

        override fun isConnected() = inner.isConnected

        override fun setSoTimeout(timeout: Int) {
            inner.soTimeout = timeout
        }

        override fun getSoTimeout() = inner.soTimeout

        override fun shutdownOutput() = inner.shutdownOutput()

        override fun shutdownInput() = inner.shutdownInput()

        override fun isInputShutdown() = inner.isInputShutdown

        override fun isOutputShutdown() = inner.isOutputShutdown

        override fun setTcpNoDelay(on: Boolean) {}

        override fun getTcpNoDelay() = true

        override fun setKeepAlive(on: Boolean) {}

        override fun getInetAddress(): InetAddress? = inner.inetAddress

        override fun getPort() = inner.port
    }
}
