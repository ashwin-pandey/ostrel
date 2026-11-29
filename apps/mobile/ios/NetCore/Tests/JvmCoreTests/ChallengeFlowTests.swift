import XCTest
@testable import JvmCore

/// The Cloudflare challenge never completed in the hidden view of a real phone: a sub-frame navigation was cancelled for its scheme,
/// no later navigation finished, and no clearance cookie appeared. These tests pin what the host allows, says and decides.
final class ChallengeSubframeTests: XCTestCase {
    func testSubFramesMayUseTheSchemesThatNeverReachTheNetwork() {
        for u in ["about:blank", "about:srcdoc", "data:text/html,<p>x</p>", "blob:https://challenges.example.invalid/0f8c"] {
            XCTAssertTrue(ExtWebPolicy.allowsSubframeNavigation(to: u), u)
            XCTAssertNil(ExtWebPolicy.refusalReason(forSubframe: u), u)
        }
    }

    func testTheMainFrameStaysHttpsOnly() {
        for u in ["about:srcdoc", "data:text/html,x", "blob:https://example.invalid/x"] {
            XCTAssertFalse(ExtWebPolicy.allowsNavigation(to: u), u)
            XCTAssertEqual(ExtWebPolicy.refusalReason(for: u), "scheme", u)
        }
        XCTAssertTrue(ExtWebPolicy.allowsNavigation(to: "about:blank"))
    }

    func testSubFramesStillRefuseWhatReachesTheNetworkUnsafely() {
        for u in ["http://example.invalid/", "ftp://example.invalid/", "file:///etc/passwd", "javascript:alert(1)", "https://127.0.0.1/", "https://printer.local/", "blob:http://example.invalid/x", "blob:https://127.0.0.1/x", "blob:null/abc"] {
            XCTAssertFalse(ExtWebPolicy.allowsSubframeNavigation(to: u), u)
            XCTAssertNotNil(ExtWebPolicy.refusalReason(forSubframe: u), u)
        }
    }

    func testSubFramesMayLoadOrdinaryPublicHttps() {
        XCTAssertTrue(ExtWebPolicy.allowsSubframeNavigation(to: "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/orchestrate"))
    }

    func testTheReasonAlwaysAgreesWithTheSubFramePolicy() {
        for u in ["about:blank", "about:srcdoc", "data:x", "blob:https://a.example.invalid/x", "http://a.invalid/", "garbage", "https://a.local/", "https://example.invalid/"] {
            XCTAssertEqual(ExtWebPolicy.refusalReason(forSubframe: u) == nil, ExtWebPolicy.allowsSubframeNavigation(to: u), u)
        }
    }

    func testSchemeWordIsOnlyTheScheme() {
        XCTAssertEqual(ExtWebPolicy.schemeWord(of: "https://secret.example.invalid/a?b=c"), "https")
        XCTAssertEqual(ExtWebPolicy.schemeWord(of: "BLOB:https://x/y"), "blob")
        XCTAssertEqual(ExtWebPolicy.schemeWord(of: "about:blank"), "about")
        XCTAssertEqual(ExtWebPolicy.schemeWord(of: "data:text/html,secret"), "data")
        XCTAssertEqual(ExtWebPolicy.schemeWord(of: "no scheme at all"), "none")
        XCTAssertEqual(ExtWebPolicy.schemeWord(of: ""), "none")
        XCTAssertEqual(ExtWebPolicy.schemeWord(of: "x-very-long-custom-scheme-name://a"), "other")
        XCTAssertEqual(ExtWebPolicy.schemeWord(of: "1http://a"), "none")
    }
}

final class ChallengeDiagnosticsTests: XCTestCase {
    func testALoggedCancellationNamesTheSchemeAndTheFrameButNeverTheAddress() {
        let line = WebFlowLog.navCancel(reason: "scheme", scheme: ExtWebPolicy.schemeWord(of: "blob:https://secret.example.invalid/abc"), mainFrame: false)
        XCTAssertEqual(line, "[JvmServer] web.nav cancel reason=scheme scheme=blob frame=sub")
        XCTAssertFalse(line.contains("secret"))
    }

    func testAFailureNamesTheErrorDomainAndCode() {
        XCTAssertEqual(WebFlowLog.navFail(domain: "WebKitErrorDomain", code: 102, mainFrame: true), "[JvmServer] web.nav fail domain=WebKitErrorDomain code=102 frame=main")
    }

    func testTheErrorDomainIsKeptPlain() {
        let line = WebFlowLog.navFail(domain: "bad domain /private/x https://h.example.invalid", code: 1, mainFrame: true)
        XCTAssertFalse(line.contains("/private"))
        XCTAssertFalse(line.contains("https"))
        XCTAssertLessThan(line.count, 100)
    }

    func testNavigationLinesMarkASubFrameAndLeaveTheMainFrameUnmarked() {
        XCTAssertEqual(WebFlowLog.navStart(count: 3, mainFrame: false), "[JvmServer] web.nav start n=3 frame=sub")
        XCTAssertEqual(WebFlowLog.navStart(count: 3, mainFrame: true), "[JvmServer] web.nav start n=3")
        XCTAssertEqual(WebFlowLog.navFinish(count: 2, mainFrame: false), "[JvmServer] web.nav finish n=2 frame=sub")
    }

    func testTheOtherNewLines() {
        XCTAssertEqual(WebFlowLog.escalate(afterSeconds: 8), "[JvmServer] web.escalate visible after=8s")
        XCTAssertEqual(WebFlowLog.result(passed: true, ms: 900), "[JvmServer] web.result passed ms=900")
        XCTAssertEqual(WebFlowLog.poll(cookies: 3, clearance: false), "[JvmServer] web.poll cookies=3 clearance=no")
    }
}

final class ChallengePageTests: XCTestCase {
    func testTheTitlesOfTheChallengePagesAreRecognised() {
        for t in ["Just a moment...", "just a moment", "Attention Required! | Cloudflare", "Checking your browser before accessing", "Please wait...", "DDoS-Guard", "Verifying you are human"] {
            XCTAssertTrue(ChallengePage.looksLikeChallenge(title: t), t)
        }
    }

    func testAnOrdinaryPageIsNotAChallenge() {
        for t in ["Series One - Reader", "Home", "A moment in time", "Latest chapters"] { XCTAssertFalse(ChallengePage.looksLikeChallenge(title: t), t) }
    }

    func testNoTitleYetIsNotAnAnswer() {
        XCTAssertFalse(ChallengePage.isPassed(title: nil))
        XCTAssertFalse(ChallengePage.isPassed(title: ""))
        XCTAssertFalse(ChallengePage.isPassed(title: "   "))
        XCTAssertTrue(ChallengePage.isPassed(title: "Series One"))
        XCTAssertFalse(ChallengePage.isPassed(title: "Just a moment..."))
    }

    func testBackAtTheOriginalPageMeansTheSameAddressWithoutTheChallengeQuery() {
        XCTAssertTrue(ChallengePage.isOriginalPage("https://www.example.invalid/series/x?a=1", original: "https://www.example.invalid/series/x?a=1"))
        XCTAssertTrue(ChallengePage.isOriginalPage("https://www.example.invalid/series/x?a=1&__cf_chl_tk=abc", original: "https://www.example.invalid/series/x?a=1"))
        XCTAssertFalse(ChallengePage.isOriginalPage("https://www.example.invalid/cdn-cgi/challenge-platform/x", original: "https://www.example.invalid/series/x"))
        XCTAssertFalse(ChallengePage.isOriginalPage("https://other.example.invalid/series/x", original: "https://www.example.invalid/series/x"))
        XCTAssertFalse(ChallengePage.isOriginalPage("not a url", original: "https://www.example.invalid/series/x"))
    }
}

final class ChallengeHandlerTests: XCTestCase {
    static let ua = "Mozilla/5.0 Ostrel Test"
    var sent: [[String: Any]] = []
    var opened: [WebOpenRequest] = []
    var finishSolve: [String: (WebSolveResult) -> Void] = [:]
    var solvedEvents: [WebSolved] = []
    var solvedDone: (() -> Void)?
    var lines: [String] = []
    var handler: HostFrameHandler!

    override func setUp() {
        sent = []; opened = []; finishSolve = [:]; solvedEvents = []; solvedDone = nil; lines = []
        handler = HostFrameHandler(
            send: { [unowned self] d in sent.append(try! JSONSerialization.jsonObject(with: d) as! [String: Any]) }, close: { _ in }, net: { _, _ in },
            web: WebHooks(expectedUserAgent: Self.ua, open: { [unowned self] r, done in opened.append(r); finishSolve[r.viewId] = done }, cancel: { _ in },
                          solved: { [unowned self] s, done in solvedEvents.append(s); solvedDone = done }, afterDelay: { _, _ in }),
            log: { [unowned self] in lines.append($0) })
        handler.start()
        feed(["v": 1, "t": "ready", "id": "hello"])
        sent = []
    }
    private func feed(_ o: [String: Any]) { handler.receive(try! JSONSerialization.data(withJSONObject: o)) }
    private func call() -> String { handler.call(pkg: "p.q", method: "m", args: [], timeoutMs: 1000) { _ in }; return sent.removeLast()["id"] as! String }
    private func open(call: String, visible: Bool = false, id: String = "w1", url: String = "https://www.example.invalid/series/x") {
        feed(["v": 1, "t": "web.open", "id": id, "callId": call, "url": url, "userAgent": Self.ua, "visible": visible, "timeoutMs": 120_000])
    }
    private func cookie(_ name: String) -> ExtCookie { ExtCookie(name: name, value: "v", domain: ".example.invalid", path: "/", secure: true, httpOnly: false, expires: nil) }
    private var last: [String: Any]? { sent.last }

    func testAHiddenViewIsToldWhenToShowItselfAndAVisibleOneIsNot() {
        let c = call()
        open(call: c)
        XCTAssertEqual(opened.last?.escalateAfter, ExtWebPolicy.escalationSeconds)
        XCTAssertEqual(ExtWebPolicy.escalationSeconds, 8)
        finishSolve.values.first?(.failed(code: "timeout"))
        open(call: c, visible: true, id: "w2", url: "https://www.example.invalid/y")
        XCTAssertEqual(opened.last?.visible, true)
        XCTAssertNil(opened.last?.escalateAfter)
    }

    func testAPageThatLoadedWithNoChallengeAndNoCookiesEndsTheSolveOkWithoutBotheringCore() throws {
        open(call: call())
        let viewId = try XCTUnwrap(finishSolve.keys.first)
        finishSolve[viewId]?(.passed(url: "https://www.example.invalid/series/x", cookies: []))
        XCTAssertTrue(solvedEvents.isEmpty)
        XCTAssertEqual(last?["t"] as? String, "web.done")
        XCTAssertEqual(last?["ok"] as? Bool, true)
        XCTAssertTrue(lines.contains { $0.contains("web.result passed") }, lines.joined(separator: "\n"))
    }

    func testAPassedPageWithCookiesHandsThemToCoreAndWaitsForTheAck() throws {
        open(call: call())
        let viewId = try XCTUnwrap(finishSolve.keys.first)
        finishSolve[viewId]?(.passed(url: "https://www.example.invalid/series/x", cookies: [cookie("__cf_bm")]))
        XCTAssertEqual(solvedEvents.first?.cookies.map(\.name), ["__cf_bm"])
        XCTAssertNotEqual(last?["t"] as? String, "web.done")
        solvedDone?()
        XCTAssertEqual(last?["ok"] as? Bool, true)
    }

    func testASolveWithoutAClearanceCookieStillFails() throws {
        open(call: call())
        let viewId = try XCTUnwrap(finishSolve.keys.first)
        finishSolve[viewId]?(.solved(url: "https://www.example.invalid/x", cookies: [cookie("other")]))
        XCTAssertEqual(last?["ok"] as? Bool, false)
        XCTAssertEqual(last?["code"] as? String, "internal")
    }
}
