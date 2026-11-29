import XCTest
@testable import JvmCore

/// S-02: the extension web view polices navigations, not what a page loads. A content rule list blocks plain http, websockets
/// and private-looking hosts for every request the page makes, including subresources.
final class ExtWebRulesTests: XCTestCase {
    private struct Rule: Decodable {
        struct Trigger: Decodable { let urlFilter: String; let resourceType: [String]?; enum CodingKeys: String, CodingKey { case urlFilter = "url-filter", resourceType = "resource-type" } }
        struct Action: Decodable { let type: String }
        let trigger: Trigger
        let action: Action
    }
    private var rules: [Rule] { try! JSONDecoder().decode([Rule].self, from: Data(ExtWebRules.json.utf8)) }
    /// Whether any rule would block `url` (WebKit matches the url filter against the whole URL, case-insensitively).
    private func blocked(_ url: String) -> Bool {
        rules.contains { r in
            guard r.action.type == "block", let re = try? NSRegularExpression(pattern: r.trigger.urlFilter, options: [.caseInsensitive]) else { return false }
            return re.firstMatch(in: url, range: NSRange(url.startIndex..., in: url)) != nil
        }
    }

    func testTheListIsValidJsonWithBlockRulesOnly() {
        XCTAssertFalse(rules.isEmpty)
        XCTAssertTrue(rules.allSatisfy { $0.action.type == "block" })
        XCTAssertLessThan(ExtWebRules.json.utf8.count, 20_000)
    }

    func testEveryUrlFilterIsAValidRegularExpression() {
        for r in rules { XCTAssertNoThrow(try NSRegularExpression(pattern: r.trigger.urlFilter), r.trigger.urlFilter) }
    }

    func testPlainHttpAndWebSocketsAreBlocked() {
        for u in ["http://example.invalid/x.png", "ws://example.invalid/socket", "wss-not://x", "HTTP://EXAMPLE.INVALID/", "ws://203.0.113.5/"] where !u.hasPrefix("wss-not") {
            XCTAssertTrue(blocked(u), u)
        }
    }

    func testPrivateLoopbackLinkLocalAndLocalNamesAreBlockedEvenOverHttps() {
        let urls = [
            "https://127.0.0.1/", "https://127.1.2.3:8443/x", "https://10.0.0.5/", "https://192.168.1.1/admin", "https://172.16.0.1/", "https://172.31.255.1/",
            "https://169.254.169.254/latest", "https://0.0.0.0/", "https://100.64.0.1/", "https://localhost/", "https://localhost:3000/", "https://printer.local/",
            "https://nas.local:5000/", "https://router.internal/", "https://box.lan/", "https://x.home.arpa/", "https://[::1]/", "https://[fe80::1]/",
            "https://[fd00::1]/", "https://user:pw@example.invalid/",
        ]
        for u in urls { XCTAssertTrue(blocked(u), u) }
    }

    func testAnyIpLiteralIsBlocked() {
        for u in ["https://8.8.8.8/", "https://2130706433/", "https://0x7f.1/", "https://0x7f000001/", "https://[2001:4860:4860::8888]/"] { XCTAssertTrue(blocked(u), u) }
    }

    func testOrdinaryPublicHttpsPagesAndTheirResourcesAreNotBlocked() {
        let urls = [
            "https://example.invalid/", "https://www.example.invalid/series/x?y=1", "https://cdn.example.invalid/a/b.js", "https://challenges.cloudflare.com/turnstile/v0/api.js",
            "https://static.example.co.uk:443/x.css", "https://a-b.example.invalid/172.16.0.1", "https://example.invalid/?next=http://10.0.0.1/", "https://localhost.example.invalid/",
            "https://10.example.invalid/", "https://my.localhost-fan.example.invalid/", "about:blank", "data:text/html,<p>x</p>",
            "about:srcdoc", "data:image/png;base64,AAAA", "blob:https://challenges.cloudflare.com/0f8c1e22-aaaa-bbbb-cccc-123456789abc", "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1",
            "https://www.example.invalid/cdn-cgi/challenge-platform/scripts/jsd/main.js", "https://static.cloudflareinsights.com/beacon.min.js",
        ]
        for u in urls { XCTAssertFalse(blocked(u), u) }
    }

    func testTheNavigationPolicyAndTheRulesAgreeOnWhatIsPublic() {
        for u in ["https://example.invalid/", "http://example.invalid/", "https://127.0.0.1/", "https://printer.local/", "https://localhost/", "https://8.8.8.8/", "https://example.invalid:8443/"] {
            if ExtWebPolicy.refusalReason(for: u) != nil && u.hasPrefix("http") && u != "https://example.invalid:8443/" { XCTAssertTrue(blocked(u), u) }
        }
    }

    func testTheIdentifierNamesTheVersionSoAChangedListIsCompiledAgain() {
        XCTAssertTrue(ExtWebRules.identifier.hasPrefix("ostrel-ext-web-"))
        XCTAssertNotNil(ExtWebRules.identifier.range(of: "^[A-Za-z0-9-]+$", options: .regularExpression))
    }
}
