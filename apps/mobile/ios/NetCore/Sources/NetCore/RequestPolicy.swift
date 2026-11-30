import Foundation

enum NetErrorCode: String {
    case blockedAddress = "BLOCKED_ADDRESS"
    case timeout = "TIMEOUT"
    case bodyTooLarge = "BODY_TOO_LARGE"
    case badUrl = "BAD_URL"
    case network = "NETWORK"
    case aborted = "ABORTED"
    case pathEscape = "PATH_ESCAPE"
    case storageFull = "STORAGE_FULL"
}

/// An error the web layer understands: `code` is one of the plugin error codes in the Phase 2 plan (task 2.6).
struct NetError: Error, CustomStringConvertible {
    let code: NetErrorCode
    let message: String
    init(_ code: NetErrorCode, _ message: String) {
        self.code = code
        self.message = message
    }
    var description: String { "\(code.rawValue): \(message)" }
}

/// What core hands over: an already checked address in parts. The plugin rebuilds the URL itself and checks again.
struct RequestComponents: Equatable {
    var scheme: String
    var host: String
    var port: Int
    var pathAndQuery: String
}

enum RequestPolicy {
    /// Headers the adapter owns, so a request may not set them. `proxy-*` is matched by prefix.
    /// `cookie` is deliberately not here: core's gateway removes source-supplied cookies and adds the jar's own before the
    /// request reaches this plugin, so the plugin must forward `cookie` (security review S1-02). core's limits.ts keeps
    /// `cookie` in its own list because that list guards what a *source* may set.
    /// `accept-encoding` is the host's too: URLSession decodes a response only when it chose that header itself. A caller's
    /// `gzip, deflate, br, zstd` made the body arrive still compressed (the host strips Content-Encoding from the reply), and the
    /// extension read binary. Without it URLSession sends its own and decodes gzip, deflate and br.
    static let deniedHeaders: Set<String> = ["host", "content-length", "connection", "transfer-encoding", "upgrade", "accept-encoding"]

    static let maxMemoryBodyBytes = 10 * 1024 * 1024
    static let maxFileBodyBytes = 50 * 1024 * 1024

    /// Lower-cases names and drops denied headers, malformed names and values with CR, LF or NUL.
    static func sanitize(_ headers: [String: String]) -> [String: String] {
        var out: [String: String] = [:]
        for (raw, value) in headers {
            let name = raw.lowercased()
            if deniedHeaders.contains(name) || name.hasPrefix("proxy-") { continue }
            if name.isEmpty || !name.unicodeScalars.allSatisfy({ tokenChars.contains($0) }) { continue }
            if value.unicodeScalars.contains(where: { $0 == "\r" || $0 == "\n" || $0 == "\0" }) { continue }
            out[name] = value
        }
        return out
    }

    private static let tokenChars = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyz0123456789!#$%&'*+.^_`|~-")
    private static let pathChars = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~!$&'()*+,;=:@/?%")

    private static let domainRegex = try! NSRegularExpression(pattern: "^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$")

    /// The same rule as core's DOMAIN_RE (without the `*.` form): lower-case ASCII labels, at least one dot, an
    /// alphabetic top-level label. IP literals and `localhost` are not names, so they are refused here too.
    static func isValidHost(_ host: String) -> Bool {
        guard host.utf8.count <= 253 else { return false }
        return domainRegex.firstMatch(in: host, range: NSRange(host.startIndex..., in: host)) != nil
    }

    /// Percent-encodes bytes outside the URL character set (so `URLComponents` can never be handed something it
    /// would crash on) and rejects control characters, spaces, backslashes, fragments and malformed `%` escapes.
    static func encodePathAndQuery(_ raw: String) throws -> String {
        guard raw.hasPrefix("/") else { throw NetError(.badUrl, "path must start with /") }
        var out = ""
        let bytes = Array(raw.utf8)
        var i = 0
        while i < bytes.count {
            let b = bytes[i]
            if b < 0x21 || b == 0x7f || b == 0x5c || b == 0x23 { throw NetError(.badUrl, "control character, space, backslash or fragment in the path") }
            if b == 0x25 {
                guard i + 2 < bytes.count, isHex(bytes[i + 1]), isHex(bytes[i + 2]) else { throw NetError(.badUrl, "malformed % escape") }
                out += String(decoding: bytes[i...(i + 2)], as: UTF8.self)
                i += 3
                continue
            }
            if b >= 0x80 {
                out += String(format: "%%%02X", b)
            } else if pathChars.contains(Unicode.Scalar(b)) {
                out.unicodeScalars.append(Unicode.Scalar(b))
            } else {
                throw NetError(.badUrl, "character not allowed in the path")
            }
            i += 1
        }
        return out
    }

    private static func isHex(_ b: UInt8) -> Bool {
        (0x30...0x39).contains(b) || (0x41...0x46).contains(b) || (0x61...0x66).contains(b)
    }

    /// The URL for these components, rebuilt with `URLComponents` and checked back against the request: https on port 443, and plain
    /// http on port 80 only when the client has been told to allow it (it is off until the address pinning below is wired for it).
    static func url(for c: RequestComponents, allowPlainHttp: Bool = false) throws -> URL {
        switch c.scheme {
        case "https": guard c.port == 443 else { throw NetError(.badUrl, "only port 443 is allowed") }
        case "http":
            guard allowPlainHttp else { throw NetError(.badUrl, "only https is allowed") }
            guard c.port == 80 else { throw NetError(.badUrl, "only port 80 is allowed for http") }
        default: throw NetError(.badUrl, "only https is allowed")
        }
        guard isValidHost(c.host) else { throw NetError(.badUrl, "host is not a valid domain name") }
        let encoded = try encodePathAndQuery(c.pathAndQuery)
        return try build(scheme: c.scheme, host: c.host, port: nil, encoded: encoded)
    }

    /// Shared by the https path and the DEBUG fixture path (which uses plain http and a literal address).
    static func build(scheme: String, host: String, port: Int?, encoded: String) throws -> URL {
        var comps = URLComponents()
        comps.scheme = scheme
        comps.host = host
        if let port { comps.port = port }
        if let q = encoded.firstIndex(of: "?") {
            comps.percentEncodedPath = String(encoded[..<q])
            comps.percentEncodedQuery = String(encoded[encoded.index(after: q)...])
        } else {
            comps.percentEncodedPath = encoded
        }
        // An IPv6 literal is written in brackets in an address and reported without them by `URL.host`.
        let bare = host.hasPrefix("[") && host.hasSuffix("]") ? String(host.dropFirst().dropLast()) : host
        guard let url = comps.url, url.user == nil, url.password == nil, url.fragment == nil,
              url.host?.lowercased() == bare.lowercased(), url.scheme == scheme else {
            throw NetError(.badUrl, "the rebuilt address does not match the request")
        }
        return url
    }

    /// `saveTo` is relative to the storage root and may not leave it.
    static func savePath(_ saveTo: String, root: URL) throws -> URL {
        if saveTo.hasPrefix("/") || saveTo.contains("\\") || saveTo.contains("\0") { throw NetError(.pathEscape, "saveTo escapes the storage root") }
        var parts: [String] = []
        for part in saveTo.split(separator: "/", omittingEmptySubsequences: false) {
            if part.isEmpty || part == "." { continue }
            if part == ".." {
                if parts.isEmpty { throw NetError(.pathEscape, "saveTo escapes the storage root") }
                parts.removeLast()
            } else {
                parts.append(String(part))
            }
        }
        if parts.isEmpty { throw NetError(.pathEscape, "saveTo names the storage root itself") }
        var url = root
        for p in parts { url.appendPathComponent(p) }
        let base = root.resolvingSymlinksInPath().path
        let real = url.deletingLastPathComponent().resolvingSymlinksInPath().appendingPathComponent(url.lastPathComponent).path
        guard real.hasPrefix(base + "/") else { throw NetError(.pathEscape, "saveTo escapes the storage root") }
        return url
    }
}

/// URLSession folds repeated headers into one comma-joined string. Set-Cookie must stay separate values, and an
/// `Expires=Wed, 21 Oct ...` date contains a comma, so a split happens only where a new `name=` starts.
enum SetCookieSplitter {
    static func split(_ combined: String) -> [String] {
        var parts: [String] = []
        var current = ""
        let chars = Array(combined)
        var i = 0
        while i < chars.count {
            let ch = chars[i]
            if ch == ",", startsNewCookie(chars, after: i) {
                parts.append(current.trimmingCharacters(in: .whitespaces))
                current = ""
            } else {
                current.append(ch)
            }
            i += 1
        }
        let last = current.trimmingCharacters(in: .whitespaces)
        if !last.isEmpty { parts.append(last) }
        return parts
    }

    private static let token = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!#$%&'*+.^_`|~-")

    private static func startsNewCookie(_ chars: [Character], after comma: Int) -> Bool {
        var j = comma + 1
        while j < chars.count, chars[j] == " " { j += 1 }
        var n = 0
        while j < chars.count, chars[j].unicodeScalars.allSatisfy({ token.contains($0) }) {
            j += 1
            n += 1
        }
        return n > 0 && j < chars.count && chars[j] == "="
    }
}
