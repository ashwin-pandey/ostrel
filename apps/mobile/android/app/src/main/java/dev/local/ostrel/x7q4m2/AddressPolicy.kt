package dev.local.ostrel.x7q4m2

import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress

/**
 * Which addresses may never be contacted. Mirrors packages/core/src/net/private-address.ts (and AddressPolicy.swift on iOS)
 * row for row. Anything that does not parse counts as private.
 */
object AddressPolicy {
    fun isPrivate(address: InetAddress): Boolean {
        val b = address.address.map { it.toInt() and 0xff }
        return when (address) {
            is Inet4Address -> privateV4(b)
            is Inet6Address -> privateV6(b)
            else -> true
        }
    }

    fun isPrivateText(ip: String): Boolean {
        // Only numeric text is parsed here (no name lookup): getByName on a literal never touches the network.
        if (!ip.all { it.isDigit() || it == '.' || it == ':' || it in 'a'..'f' || it in 'A'..'F' }) return true
        return try {
            isPrivate(InetAddress.getByName(ip))
        } catch (_: Exception) {
            true
        }
    }

    private fun zero(b: List<Int>, from: Int, to: Int) = (from until to).all { b[it] == 0 }

    private fun privateV6(b: List<Int>): Boolean {
        if (zero(b, 0, 10) && b[10] == 0xff && b[11] == 0xff) return privateV4(b.subList(12, 16)) // ::ffff:a.b.c.d
        if (zero(b, 0, 12)) return privateV4(b.subList(12, 16)) // ::, ::1, IPv4-compatible
        if (b[0] == 0 && b[1] == 0x64 && b[2] == 0xff && b[3] == 0x9b && zero(b, 4, 12)) return privateV4(b.subList(12, 16)) // NAT64
        if (b[0] == 0x20 && b[1] == 0x02) return privateV4(b.subList(2, 6)) // 6to4
        if (b[0] and 0xfe == 0xfc) return true // fc00::/7
        if (b[0] == 0xfe && b[1] and 0xc0 == 0x80) return true // fe80::/10
        if (b[0] == 0xff) return true // ff00::/8
        if (b[0] == 0xfe && b[1] and 0xc0 == 0xc0) return true // fec0::/10 site-local
        if (b[0] == 0x20 && b[1] == 0x01 && b[2] == 0 && b[3] == 0) return true // 2001::/32 Teredo
        if (b[0] == 0x20 && b[1] == 0x01 && b[2] == 0x0d && b[3] == 0xb8) return true // 2001:db8::/32 documentation
        if (b[0] == 0 && b[1] == 0x64 && b[2] == 0xff && b[3] == 0x9b && b[4] == 0 && b[5] == 1) return true // 64:ff9b:1::/48
        if (b[0] == 0x01 && b[1] == 0 && zero(b, 2, 8)) return true // 100::/64 discard-only
        return false
    }

    private fun privateV4(b: List<Int>): Boolean {
        val a = b[0]
        val c = b[1]
        val d = b[2]
        return a == 0 ||
            a == 10 ||
            a == 127 ||
            (a == 100 && c in 64..127) ||
            (a == 169 && c == 254) ||
            (a == 172 && c in 16..31) ||
            (a == 192 && c == 0 && d == 0) ||
            (a == 192 && c == 168) ||
            (a == 198 && (c == 18 || c == 19)) ||
            (a == 192 && c == 88 && d == 99) ||
            (a == 192 && c == 0 && d == 2) ||
            (a == 198 && c == 51 && d == 100) ||
            (a == 203 && c == 0 && d == 113) ||
            a >= 224
    }
}
