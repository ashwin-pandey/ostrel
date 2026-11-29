import Foundation

/// Rules for the extension WebView (docs/JVM_LOOPBACK_PROTOCOL.md section 4.3, J7.1). This is the third kind of
/// WKWebView in the app: separate from the Capacitor one, non-persistent, no plugin bridge. Its navigation policy can
/// check host *names* only (it cannot see the resolved address), so SSRF protection here is weaker than the gateway's;
/// the residual risk is recorded under J7.3.
public enum ExtWebPolicy {
    private static let blockedSuffixes = [".localhost", ".local", ".internal", ".lan", ".intranet", ".home.arpa"]

    public static func allowsNavigation(to string: String) -> Bool {
        if string == "about:blank" { return true }
        guard let c = URLComponents(string: string), c.scheme == "https", c.user == nil, c.password == nil,
              c.port == nil || c.port == 443, let raw = c.host?.lowercased(), !raw.isEmpty else { return false }
        if raw.contains(":") || raw == "localhost" || !raw.contains(".") { return false }
        if blockedSuffixes.contains(where: { raw.hasSuffix($0) }) { return false }
        guard let last = raw.split(separator: ".").last else { return false }
        // An IP literal in any notation ends in a number: 127.0.0.1, 2130706433, 0x7f.1.
        if last.allSatisfy({ $0.isNumber }) || last.hasPrefix("0x") { return false }
        return true
    }

    /// The one User-Agent the host owns: the HTTP path and the extension WebView both send exactly this, because a
    /// clearance cookie is bound to it. A browser-style string (some sources refuse requests without one).
    public static let hostUserAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"

    public static let maxUserAgentBytes = 512

    public static func isUsableUserAgent(_ ua: String) -> Bool {
        guard !ua.trimmingCharacters(in: .whitespaces).isEmpty, ua.utf8.count <= maxUserAgentBytes else { return false }
        return ua.unicodeScalars.allSatisfy { $0.value >= 0x20 && $0.value != 0x7F }
    }

    /// The clearance cookie is bound to the User-Agent, so the WebView and the HTTP client must send the same string.
    public static func userAgentsMatch(webView: String, http: String) -> Bool { webView == http }
}

public struct ExtCookie: Equatable {
    public let name: String
    public let value: String
    public let domain: String
    public let path: String
    public let secure: Bool
    public let httpOnly: Bool
    public let expires: Double?

    public init(name: String, value: String, domain: String, path: String, secure: Bool, httpOnly: Bool, expires: Double?) {
        self.name = name; self.value = value; self.domain = domain; self.path = path
        self.secure = secure; self.httpOnly = httpOnly; self.expires = expires
    }
}

/// Which WebView cookies may be copied into the core jar: only the host being solved (and its parents, never a public
/// suffix), only secure ones, bounded in size and number.
public enum ExtCookieFilter {
    public static let maxCookies = 50
    public static let maxValueBytes = 4096
    public static let clearanceNames: Set<String> = ["cf_clearance"]

    static func matches(_ cookie: ExtCookie, host: String) -> Bool {
        let d = (cookie.domain.hasPrefix(".") ? String(cookie.domain.dropFirst()) : cookie.domain).lowercased()
        guard d.contains(".") else { return false }
        let h = host.lowercased()
        return h == d || h.hasSuffix("." + d)
    }

    public static func filter(_ cookies: [ExtCookie], forHost host: String) -> [ExtCookie] {
        Array(cookies.filter { $0.secure && $0.value.utf8.count <= maxValueBytes && matches($0, host: host) }.prefix(maxCookies))
    }

    public static func hasClearance(_ cookies: [ExtCookie], forHost host: String) -> Bool {
        cookies.contains { clearanceNames.contains($0.name) && matches($0, host: host) }
    }
}

public enum ChallengeEvent: Equatable {
    case loaded(hasClearance: Bool)
    case navigationFailed
    case timedOut
    case closedByUser
}

public enum ChallengeOutcome: Equatable {
    case solved
    case failed(code: String)
}

public enum ChallengeRefusal: Equatable { case hostBusy, tooManyAttempts }

public enum ChallengeBegin: Equatable {
    case start
    case refused(ChallengeRefusal)
}

/// One solve per host at a time, at most two attempts per call. A call is solved only when a normal page loaded and a
/// clearance cookie for the host is present; a page that loaded without one is the challenge itself, so keep waiting.
public struct ChallengeCoordinator {
    public static let maxAttemptsPerCall = 2
    private var attempts: [String: Int] = [:]
    private var hostOfCall: [String: String] = [:]

    public init() {}

    public mutating func begin(callId: String, host: String) -> ChallengeBegin {
        if attempts[callId, default: 0] >= Self.maxAttemptsPerCall { return .refused(.tooManyAttempts) }
        if hostOfCall.values.contains(host) { return .refused(.hostBusy) }
        attempts[callId, default: 0] += 1
        hostOfCall[callId] = host
        return .start
    }

    public mutating func event(_ event: ChallengeEvent, forCall callId: String) -> ChallengeOutcome? {
        guard hostOfCall[callId] != nil else { return nil }
        let outcome: ChallengeOutcome
        switch event {
        case .loaded(let hasClearance):
            guard hasClearance else { return nil }
            outcome = .solved
        case .timedOut: outcome = .failed(code: "timeout")
        case .closedByUser: outcome = .failed(code: "aborted")
        case .navigationFailed: outcome = .failed(code: "internal")
        }
        hostOfCall[callId] = nil
        return outcome
    }

    /// The owning call ended: free the host and forget its attempts.
    public mutating func finish(callId: String) {
        hostOfCall[callId] = nil
        attempts[callId] = nil
    }
}
