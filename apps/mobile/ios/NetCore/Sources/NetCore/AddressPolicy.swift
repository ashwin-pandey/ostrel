import Foundation

/// Which addresses may never be contacted. Mirrors packages/core/src/net/private-address.ts row for row; both run the
/// table in packages/shared/fixtures/private-addresses.json. Anything that does not parse counts as private.
enum AddressPolicy {
    static func isPrivate(_ ip: String) -> Bool {
        if let v4 = parseV4(ip) { return privateV4(v4) }
        guard let b = parseV6(ip) else { return true }
        func zero(_ range: Range<Int>) -> Bool { b[range].allSatisfy { $0 == 0 } }
        if zero(0..<10) && b[10] == 0xff && b[11] == 0xff { return privateV4(Array(b[12..<16])) } // ::ffff:a.b.c.d
        if zero(0..<12) { return privateV4(Array(b[12..<16])) }                                  // ::, ::1, IPv4-compatible
        if b[0] == 0 && b[1] == 0x64 && b[2] == 0xff && b[3] == 0x9b && zero(4..<12) { return privateV4(Array(b[12..<16])) } // NAT64
        if b[0] == 0x20 && b[1] == 0x02 { return privateV4(Array(b[2..<6])) }                    // 6to4
        if b[0] & 0xfe == 0xfc { return true }                                                    // fc00::/7
        if b[0] == 0xfe && b[1] & 0xc0 == 0x80 { return true }                                    // fe80::/10
        if b[0] == 0xff { return true }                                                           // ff00::/8
        if b[0] == 0xfe && b[1] & 0xc0 == 0xc0 { return true }                                    // fec0::/10 site-local
        if b[0] == 0x20 && b[1] == 0x01 && b[2] == 0 && b[3] == 0 { return true }                 // 2001::/32 Teredo
        if b[0] == 0x20 && b[1] == 0x01 && b[2] == 0x0d && b[3] == 0xb8 { return true }           // 2001:db8::/32 documentation
        if b[0] == 0 && b[1] == 0x64 && b[2] == 0xff && b[3] == 0x9b && b[4] == 0 && b[5] == 1 { return true } // 64:ff9b:1::/48 local-use NAT64
        if b[0] == 0x01 && b[1] == 0 && zero(2..<8) { return true }                               // 100::/64 discard-only
        return false
    }

    private static func parseV4(_ s: String) -> [UInt8]? {
        let parts = s.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        var out: [UInt8] = []
        for p in parts {
            guard (1...3).contains(p.count), p.allSatisfy({ $0.isASCII && $0.isNumber }), let n = UInt8(p) else { return nil }
            out.append(n)
        }
        return out
    }

    private static func parseV6(_ s: String) -> [UInt8]? {
        guard s.contains(":"), s.allSatisfy({ $0.isASCII && ($0.isHexDigit || $0 == ":" || $0 == ".") }) else { return nil }
        var addr = in6_addr()
        guard inet_pton(AF_INET6, s, &addr) == 1 else { return nil }
        return withUnsafeBytes(of: &addr) { Array($0) }
    }

    private static func privateV4(_ b: [UInt8]) -> Bool {
        let a = b[0], c = b[1], d = b[2]
        return a == 0                                  // 0.0.0.0/8
            || a == 10
            || a == 127
            || (a == 100 && c >= 64 && c <= 127)       // CGNAT 100.64.0.0/10
            || (a == 169 && c == 254)
            || (a == 172 && c >= 16 && c <= 31)
            || (a == 192 && c == 0 && d == 0)          // 192.0.0.0/24
            || (a == 192 && c == 168)
            || (a == 198 && (c == 18 || c == 19))      // 198.18.0.0/15
            || (a == 192 && c == 88 && d == 99)        // 192.88.99.0/24 6to4 relay anycast
            || (a == 192 && c == 0 && d == 2)          // 192.0.2.0/24 documentation
            || (a == 198 && c == 51 && d == 100)       // 198.51.100.0/24 documentation
            || (a == 203 && c == 0 && d == 113)        // 203.0.113.0/24 documentation
            || a >= 224                                // multicast, reserved, broadcast
    }
}
