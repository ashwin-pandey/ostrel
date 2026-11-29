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

    /// Why a navigation target is refused, in a word (never the address), or nil when it is allowed. Agrees with `allowsNavigation`.
    public static func refusalReason(for string: String) -> String? {
        if string == "about:blank" { return nil }
        guard let c = URLComponents(string: string), c.scheme == "https" else { return "scheme" }
        if c.user != nil || c.password != nil { return "credentials" }
        if let port = c.port, port != 443 { return "port" }
        guard let raw = c.host?.lowercased(), !raw.isEmpty else { return "no-host" }
        if raw.contains(":") || raw == "localhost" || !raw.contains(".") { return raw.contains(":") ? "ip-literal" : "local-name" }
        if blockedSuffixes.contains(where: { raw.hasSuffix($0) }) { return "local-name" }
        if let last = raw.split(separator: ".").last, last.allSatisfy({ $0.isNumber }) || last.hasPrefix("0x") { return "ip-literal" }
        return nil
    }

    /// After this many seconds without a clearance cookie a hidden view is shown to the person as a sheet, so an interactive challenge
    /// can be completed. The host decides that; the jar cannot ask for it.
    public static let escalationSeconds = 8.0

    /// Navigations of a **sub-frame** (and what a page loads) may also use the schemes that never reach the network: `about:blank`,
    /// `about:srcdoc`, `data:`, and a `blob:` whose origin is an allowed https address. A challenge page builds its frames and workers
    /// from those; cancelling them stalls it. The main frame keeps `allowsNavigation` (https only).
    public static func allowsSubframeNavigation(to string: String) -> Bool {
        if string == "about:blank" || string == "about:srcdoc" { return true }
        let lower = string.lowercased()
        if lower.hasPrefix("data:") { return true }
        if lower.hasPrefix("blob:") {
            let rest = String(string.dropFirst(5))
            return rest.lowercased().hasPrefix("https://") && allowsNavigation(to: rest)
        }
        return allowsNavigation(to: string)
    }

    public static func refusalReason(forSubframe string: String) -> String? {
        if allowsSubframeNavigation(to: string) { return nil }
        if string.lowercased().hasPrefix("blob:") { return "blob-origin" }
        return refusalReason(for: string) ?? "scheme"
    }

    /// The scheme of an address as one plain word, for the log: `https`, `blob`, `about`, `data`; `other` when it is long or odd,
    /// `none` when there is none. Never any other part of the address.
    public static func schemeWord(of string: String) -> String {
        guard let r = string.range(of: "^[A-Za-z][A-Za-z0-9+.-]*:", options: .regularExpression) else { return "none" }
        let word = String(string[r].dropLast()).lowercased()
        return word.count <= 16 ? word : "other"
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

    /// How many solves this call has started so far.
    public func attempts(forCall callId: String) -> Int { attempts[callId, default: 0] }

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

/// The lines that tell the story of a challenge (`web.open` to `web.done`) in the diagnostics file. Plain words, ids, counts and
/// milliseconds; a host name only as a registrable domain; never an address, header, cookie or value.
public enum WebFlowLog {
    private static func shortId(_ id: String) -> String {
        let plain = String(id.prefix(12).filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" })
        return plain.isEmpty ? "-" : plain
    }
    private static func yn(_ b: Bool) -> String { b ? "yes" : "no" }

    public static func opened(call: String, url: String, hasUserAgent: Bool, visible: Bool, timeoutMs: Int) -> String {
        "[JvmServer] web.open call=\(shortId(call)) host=\(LogScrub.domain(of: URL(string: url)?.host)) ua=\(yn(hasUserAgent)) visible=\(visible) timeoutMs=\(timeoutMs)"
    }
    public static let policyAllowed = "[JvmServer] web.policy allowed"
    public static func policyBlocked(reason: String) -> String { "[JvmServer] web.policy blocked reason=\(shortId(reason))" }
    public static func view(id: String, visible: Bool) -> String { "[JvmServer] web.view id=\(shortId(id)) visible=\(visible)" }
    /// A navigation of a sub-frame says so; the main frame is the unmarked default.
    public static func navStart(count: Int, mainFrame: Bool = true) -> String { "[JvmServer] web.nav start n=\(count)" + (mainFrame ? "" : " frame=sub") }
    public static func navFinish(count: Int, mainFrame: Bool = true) -> String { "[JvmServer] web.nav finish n=\(count)" + (mainFrame ? "" : " frame=sub") }
    public static func navCancel(reason: String, scheme: String, mainFrame: Bool) -> String {
        "[JvmServer] web.nav cancel reason=\(shortId(reason)) scheme=\(shortId(scheme)) frame=\(mainFrame ? "main" : "sub")"
    }
    public static func navFail(domain: String, code: Int, mainFrame: Bool) -> String {
        // An error domain is a plain dotted name (`NSURLErrorDomain`); anything else is not logged as given.
        let plain = domain.range(of: "^[A-Za-z0-9._]{1,40}$", options: .regularExpression) != nil ? domain : "other"
        return "[JvmServer] web.nav fail domain=\(plain) code=\(code) frame=\(mainFrame ? "main" : "sub")"
    }
    public static func escalate(afterSeconds: Double) -> String { "[JvmServer] web.escalate visible after=\(Int(afterSeconds))s" }
    public static func result(passed: Bool, ms: Int) -> String { "[JvmServer] web.result \(passed ? "passed" : "failed") ms=\(ms)" }
    public static func poll(cookies: Int, clearance: Bool) -> String { "[JvmServer] web.poll cookies=\(cookies) clearance=\(yn(clearance))" }
    public static func cookies(total: Int, kept: Int, clearance: Bool) -> String { "[JvmServer] web.cookies total=\(total) kept=\(kept) clearance=\(yn(clearance))" }
    /// What the host takes from the web view after a solve (before the filter and after it).
    public static func handoff(total: Int, kept: Int, clearance: Bool) -> String { "[JvmServer] web.handoff total=\(total) kept=\(kept) clearance=\(yn(clearance))" }
    public static func result(solved: Bool, code: String?, ms: Int) -> String {
        solved ? "[JvmServer] web.result solved ms=\(ms)" : "[JvmServer] web.result failed code=\(shortId(code ?? "-")) ms=\(ms)"
    }
    public static let ackWaiting = "[JvmServer] web.ack waiting"
    public static func ackOk(ms: Int) -> String { "[JvmServer] web.ack ok ms=\(ms)" }
    public static func ackTimeout(ms: Int) -> String { "[JvmServer] web.ack timeout ms=\(ms)" }
    public static func done(ok: Bool, code: String?) -> String { "[JvmServer] web.done ok=\(ok) code=\(shortId(code ?? "-"))" }
    public static func closed(view: String, known: Bool) -> String { "[JvmServer] web.close view=\(shortId(view)) known=\(yn(known))" }
    public static func timeout(ms: Int) -> String { "[JvmServer] web.timeout ms=\(ms)" }
}

/// A WebKit content rule list for the extension web view (S-02). The navigation delegate polices main-frame and frame navigations;
/// it never sees what a page loads. These rules block, for every request the page makes: plain http, websockets, ftp and file
/// addresses, user names in addresses, IP literals in any notation (so every private, loopback and link-local range with them),
/// unqualified names such as `localhost`, and the names of local networks. WebKit's `url-filter` supports only a small regular
/// expression dialect (no alternation), so every rule is simple and the list is generated.
public enum ExtWebRules {
    /// Changes with the rules, so WebKit compiles the new list instead of reusing a stored one.
    public static let identifier = "ostrel-ext-web-1"

    public static let json: String = {
        var filters = ["^http://", "^ws://", "^ftp://", "^file://", "^https://[^/]*@", "^https://\\[", "^https://0x"]
        let ends = [":", "/", "$"]
        // 1 to 4 numeric parts: 2130706433, 127.1, 127.0.1, 127.0.0.1 (a public name never ends in a number).
        for parts in 1...4 {
            let host = (0..<parts).map { _ in "[0-9]+" }.joined(separator: "\\.")
            for end in ends { filters.append("^https://" + host + end) }
        }
        for end in ends { filters.append("^https://[^./:]+" + end) } // a name without a dot: localhost, intranet, a router's own name
        for suffix in ["local", "internal", "lan", "intranet", "localhost", "home\\.arpa"] {
            for end in ends { filters.append("^https://[^/:]*\\." + suffix + end) }
        }
        let rules = filters.map { ["trigger": ["url-filter": $0], "action": ["type": "block"]] }
        let data = (try? JSONSerialization.data(withJSONObject: rules, options: [.sortedKeys])) ?? Data("[]".utf8)
        return String(decoding: data, as: UTF8.self)
    }()
}

/// What a challenge page looks like from outside: its title. The challenge pages of the common bot protections set one of a few
/// well-known titles while they run, and the real page replaces it.
public enum ChallengePage {
    private static let markers = ["just a moment", "attention required", "checking your browser", "please wait", "ddos-guard", "verifying you are human", "verify you are human", "one more step", "security check"]

    public static func looksLikeChallenge(title: String) -> Bool {
        let t = title.lowercased()
        return markers.contains { t.contains($0) }
    }

    /// A page is passed when it has a title and it is not a challenge title (no title yet is not an answer).
    public static func isPassed(title: String?) -> Bool {
        guard let t = title?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty else { return false }
        return !looksLikeChallenge(title: t)
    }

    /// Whether `url` is the page the solve started from: same host and path, and every query item of the original still there (a
    /// challenge adds its own, such as `__cf_chl_tk`).
    public static func isOriginalPage(_ url: String, original: String) -> Bool {
        guard let a = URLComponents(string: url), let b = URLComponents(string: original), let ha = a.host?.lowercased(), let hb = b.host?.lowercased(),
              ha == hb, a.path == b.path else { return false }
        let have = Set((a.queryItems ?? []).map { "\($0.name)=\($0.value ?? "")" })
        return (b.queryItems ?? []).allSatisfy { have.contains("\($0.name)=\($0.value ?? "")") }
    }
}

