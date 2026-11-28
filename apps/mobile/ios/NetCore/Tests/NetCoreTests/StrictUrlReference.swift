import Foundation
@testable import NetCore

/// A Swift port of core's `parseStrictUrl` (packages/core/src/net/url.ts), used only to run the shared differential
/// table on this side. The plugin itself never parses a URL string: core passes components and the plugin re-checks them.
enum StrictUrlReference {
    private static let domain = try! NSRegularExpression(pattern: "^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$")
    private static let authorityAndRest = try! NSRegularExpression(pattern: "^https://([^/?#]*)([^#]*)", options: [.caseInsensitive, .dotMatchesLineSeparators])

    static func parse(_ input: String) -> RequestComponents? {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.unicodeScalars.contains(where: { $0.value <= 0x1f || (0x7f...0x9f).contains($0.value) }) { return nil }
        if text.contains("\\") { return nil }
        let ns = text as NSString
        guard let m = authorityAndRest.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) else { return nil }
        let authority = ns.substring(with: m.range(at: 1))
        var rest = ns.substring(with: m.range(at: 2))
        if authority.contains("@") || authority.hasPrefix("[") { return nil }
        var hostPart = authority
        if let colon = authority.lastIndex(of: ":") {
            hostPart = String(authority[..<colon])
            let port = String(authority[authority.index(after: colon)...])
            guard !port.isEmpty, port.allSatisfy({ $0.isASCII && $0.isNumber }), Int(port) == 443 else { return nil }
        }
        guard let host = normalizeHost(hostPart) else { return nil }
        if rest.isEmpty { rest = "/" } else if rest.hasPrefix("?") { rest = "/" + rest }
        if rest.unicodeScalars.contains(where: { CharacterSet.whitespacesAndNewlines.contains($0) }) { return nil }
        return RequestComponents(scheme: "https", host: host, port: 443, pathAndQuery: rest)
    }

    private static func normalizeHost(_ raw: String) -> String? {
        var host = raw.lowercased()
        if host.hasSuffix(".") { host.removeLast() }
        if host.isEmpty || host.contains("*") { return nil }
        if !host.allSatisfy({ $0.isASCII }) {
            var labels: [String] = []
            for label in host.split(separator: ".", omittingEmptySubsequences: false) {
                if label.allSatisfy({ $0.isASCII }) { labels.append(String(label)); continue }
                guard let encoded = Punycode.encode(String(label)) else { return nil }
                labels.append("xn--" + encoded)
            }
            host = labels.joined(separator: ".")
        }
        return domain.firstMatch(in: host, range: NSRange(host.startIndex..., in: host)) == nil ? nil : host
    }
}

/// RFC 3492 punycode encoder (enough for the differential table; no UTS 46 mapping).
enum Punycode {
    private static let base = 36, tMin = 1, tMax = 26, skew = 38, damp = 700, initialBias = 72, initialN = 128

    static func encode(_ input: String) -> String? {
        let scalars = input.unicodeScalars.map { Int($0.value) }
        var output = scalars.filter { $0 < 128 }.map { String(UnicodeScalar(UInt8($0))) }.joined()
        let basicCount = output.count
        var handled = basicCount
        if basicCount > 0 { output += "-" }
        var n = initialN, delta = 0, bias = initialBias
        while handled < scalars.count {
            guard let m = scalars.filter({ $0 >= n }).min() else { return nil }
            delta += (m - n) * (handled + 1)
            n = m
            for c in scalars {
                if c < n { delta += 1 }
                if c == n {
                    var q = delta, k = base
                    while true {
                        let t = k <= bias ? tMin : (k >= bias + tMax ? tMax : k - bias)
                        if q < t { break }
                        output.append(digit(t + (q - t) % (base - t)))
                        q = (q - t) / (base - t)
                        k += base
                    }
                    output.append(digit(q))
                    bias = adapt(delta, handled + 1, handled == basicCount)
                    delta = 0
                    handled += 1
                }
            }
            delta += 1
            n += 1
        }
        return output
    }

    private static func digit(_ d: Int) -> Character { Character(UnicodeScalar(UInt8(d < 26 ? d + 97 : d + 22))) }

    private static func adapt(_ deltaIn: Int, _ points: Int, _ first: Bool) -> Int {
        var delta = first ? deltaIn / damp : deltaIn / 2
        delta += delta / points
        var k = 0
        while delta > ((base - tMin) * tMax) / 2 {
            delta /= base - tMin
            k += base
        }
        return k + (base - tMin + 1) * delta / (delta + skew)
    }
}
