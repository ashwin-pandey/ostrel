import XCTest
@testable import JvmCore

final class ExtWebPolicyTests: XCTestCase {
    func testOnlyHttpsNamedHostsMayBeLoaded() {
        XCTAssertTrue(ExtWebPolicy.allowsNavigation(to: "https://example.invalid/path?q=1"))
        XCTAssertTrue(ExtWebPolicy.allowsNavigation(to: "https://sub.example.invalid:443/"))
        for bad in ["http://example.invalid/", "ftp://example.invalid/", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,x",
                    "https://127.0.0.1/", "https://10.0.0.1/", "https://[::1]/", "https://localhost/", "https://printer.local/",
                    "https://x.localhost/", "https://router.internal/", "https://user:pw@example.invalid/", "https://example.invalid:8443/",
                    "https://2130706433/", "https://0x7f.1/", "", "not a url", "https:///nohost"] {
            XCTAssertFalse(ExtWebPolicy.allowsNavigation(to: bad), bad)
        }
    }
    func testHostUserAgentConstantIsUsableAndLooksLikeABrowser() {
        XCTAssertTrue(ExtWebPolicy.isUsableUserAgent(ExtWebPolicy.hostUserAgent))
        XCTAssertTrue(ExtWebPolicy.hostUserAgent.hasPrefix("Mozilla/5.0 "))
        XCTAssertFalse(ExtWebPolicy.hostUserAgent.lowercased().contains("okhttp"))
    }

    func testBlankPageIsAllowedAsTheStartingPoint() { XCTAssertTrue(ExtWebPolicy.allowsNavigation(to: "about:blank")) }

    func testUserAgentMustBeUsableAndExact() {
        XCTAssertTrue(ExtWebPolicy.isUsableUserAgent("Mozilla/5.0 (X) Test"))
        for bad in ["", "   ", "a\nb", "a\u{0}b", String(repeating: "a", count: 513)] { XCTAssertFalse(ExtWebPolicy.isUsableUserAgent(bad)) }
        XCTAssertTrue(ExtWebPolicy.userAgentsMatch(webView: "Mozilla/5.0 A", http: "Mozilla/5.0 A"))
        XCTAssertFalse(ExtWebPolicy.userAgentsMatch(webView: "Mozilla/5.0 A", http: "Mozilla/5.0 a"))
        XCTAssertFalse(ExtWebPolicy.userAgentsMatch(webView: "Mozilla/5.0 A ", http: "Mozilla/5.0 A"))
    }
}

final class ExtCookieFilterTests: XCTestCase {
    private func c(_ name: String, _ domain: String, value: String = "v", secure: Bool = true) -> ExtCookie {
        ExtCookie(name: name, value: value, domain: domain, path: "/", secure: secure, httpOnly: true, expires: nil)
    }
    func testKeepsOnlyCookiesForTheHostBeingSolved() {
        let kept = ExtCookieFilter.filter([c("a", "example.invalid"), c("b", ".example.invalid"), c("c", "other.invalid"),
                                           c("d", "notexample.invalid"), c("e", "evil-example.invalid"), c("f", "sub.example.invalid")],
                                          forHost: "example.invalid")
        XCTAssertEqual(kept.map(\.name), ["a", "b"])
    }
    func testSubdomainHostAcceptsParentDomainCookies() {
        XCTAssertEqual(ExtCookieFilter.filter([c("a", ".example.invalid")], forHost: "www.example.invalid").map(\.name), ["a"])
    }
    func testDropsInsecureAndOversizedAndExcessCookies() {
        let big = String(repeating: "x", count: ExtCookieFilter.maxValueBytes + 1)
        XCTAssertTrue(ExtCookieFilter.filter([c("a", "example.invalid", secure: false)], forHost: "example.invalid").isEmpty)
        XCTAssertTrue(ExtCookieFilter.filter([c("a", "example.invalid", value: big)], forHost: "example.invalid").isEmpty)
        let many = (0..<(ExtCookieFilter.maxCookies + 10)).map { c("n\($0)", "example.invalid") }
        XCTAssertEqual(ExtCookieFilter.filter(many, forHost: "example.invalid").count, ExtCookieFilter.maxCookies)
    }
    func testClearanceDetectionLooksAtNamesForTheHost() {
        XCTAssertTrue(ExtCookieFilter.hasClearance([c("cf_clearance", ".example.invalid")], forHost: "example.invalid"))
        XCTAssertFalse(ExtCookieFilter.hasClearance([c("cf_clearance", "other.invalid")], forHost: "example.invalid"))
        XCTAssertFalse(ExtCookieFilter.hasClearance([c("session", "example.invalid")], forHost: "example.invalid"))
    }
}

final class ChallengeCoordinatorTests: XCTestCase {
    func testOneSolveAtATimePerHost() {
        var c = ChallengeCoordinator()
        XCTAssertEqual(c.begin(callId: "c1", host: "example.invalid"), .start)
        XCTAssertEqual(c.begin(callId: "c2", host: "example.invalid"), .refused(.hostBusy))
        XCTAssertEqual(c.begin(callId: "c2", host: "other.invalid"), .start)
    }
    func testTwoAttemptsPerCall() {
        var c = ChallengeCoordinator()
        for _ in 0..<2 { XCTAssertEqual(c.begin(callId: "c1", host: "example.invalid"), .start); _ = c.event(.timedOut, forCall: "c1") }
        XCTAssertEqual(c.begin(callId: "c1", host: "example.invalid"), .refused(.tooManyAttempts))
        XCTAssertEqual(c.begin(callId: "c2", host: "example.invalid"), .start, "another call has its own budget")
    }
    func testSolvedOnlyWhenAClearanceCookieIsPresentOnLoad() {
        var c = ChallengeCoordinator()
        _ = c.begin(callId: "c1", host: "example.invalid")
        XCTAssertNil(c.event(.loaded(hasClearance: false), forCall: "c1"), "challenge page still showing: keep waiting")
        XCTAssertEqual(c.event(.loaded(hasClearance: true), forCall: "c1"), .solved)
        XCTAssertEqual(c.begin(callId: "c3", host: "example.invalid"), .start, "host is free again")
    }
    func testFailureCodesAndHostRelease() {
        var c = ChallengeCoordinator()
        _ = c.begin(callId: "c1", host: "example.invalid")
        XCTAssertEqual(c.event(.timedOut, forCall: "c1"), .failed(code: "timeout"))
        _ = c.begin(callId: "c1", host: "example.invalid")
        XCTAssertEqual(c.event(.closedByUser, forCall: "c1"), .failed(code: "aborted"))
        _ = c.begin(callId: "c9", host: "example.invalid")
        XCTAssertEqual(c.event(.navigationFailed, forCall: "c9"), .failed(code: "internal"))
    }
    func testEventsForUnknownCallsAreIgnoredAndFinishFreesTheHost() {
        var c = ChallengeCoordinator()
        XCTAssertNil(c.event(.loaded(hasClearance: true), forCall: "ghost"))
        _ = c.begin(callId: "c1", host: "example.invalid")
        c.finish(callId: "c1")
        XCTAssertEqual(c.begin(callId: "c2", host: "example.invalid"), .start)
    }
}
