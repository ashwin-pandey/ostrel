import XCTest
@testable import JvmCore

final class WebFlowLogTests: XCTestCase {
    func testTheLinesThatTellTheChallengeStory() {
        XCTAssertEqual(WebFlowLog.opened(call: "c7", url: "https://www.example.invalid/series/x?y=1", hasUserAgent: true, visible: false, timeoutMs: 120_000),
                       "[JvmServer] web.open call=c7 host=example.invalid ua=yes visible=false timeoutMs=120000")
        XCTAssertEqual(WebFlowLog.opened(call: "c7", url: "not a url", hasUserAgent: false, visible: true, timeoutMs: 5000), "[JvmServer] web.open call=c7 host=- ua=no visible=true timeoutMs=5000")
        XCTAssertEqual(WebFlowLog.policyAllowed, "[JvmServer] web.policy allowed")
        XCTAssertEqual(WebFlowLog.policyBlocked(reason: "user-agent"), "[JvmServer] web.policy blocked reason=user-agent")
        XCTAssertEqual(WebFlowLog.view(id: "v1", visible: false), "[JvmServer] web.view id=v1 visible=false")
        XCTAssertEqual(WebFlowLog.navStart(count: 2), "[JvmServer] web.nav start n=2")
        XCTAssertEqual(WebFlowLog.navFinish(count: 1), "[JvmServer] web.nav finish n=1")
        XCTAssertEqual(WebFlowLog.navCancel(reason: "port", scheme: "https", mainFrame: true), "[JvmServer] web.nav cancel reason=port scheme=https frame=main")
        XCTAssertEqual(WebFlowLog.navFail(domain: "NSURLErrorDomain", code: -1009, mainFrame: false), "[JvmServer] web.nav fail domain=NSURLErrorDomain code=-1009 frame=sub")
        XCTAssertEqual(WebFlowLog.cookies(total: 5, kept: 2, clearance: true), "[JvmServer] web.cookies total=5 kept=2 clearance=yes")
        XCTAssertEqual(WebFlowLog.cookies(total: 0, kept: 0, clearance: false), "[JvmServer] web.cookies total=0 kept=0 clearance=no")
        XCTAssertEqual(WebFlowLog.handoff(total: 3, kept: 2, clearance: true), "[JvmServer] web.handoff total=3 kept=2 clearance=yes")
        XCTAssertEqual(WebFlowLog.result(solved: true, code: nil, ms: 4200), "[JvmServer] web.result solved ms=4200")
        XCTAssertEqual(WebFlowLog.result(solved: false, code: "timeout", ms: 120_000), "[JvmServer] web.result failed code=timeout ms=120000")
        XCTAssertEqual(WebFlowLog.ackWaiting, "[JvmServer] web.ack waiting")
        XCTAssertEqual(WebFlowLog.ackOk(ms: 130), "[JvmServer] web.ack ok ms=130")
        XCTAssertEqual(WebFlowLog.ackTimeout(ms: 10_000), "[JvmServer] web.ack timeout ms=10000")
        XCTAssertEqual(WebFlowLog.done(ok: false, code: "internal"), "[JvmServer] web.done ok=false code=internal")
        XCTAssertEqual(WebFlowLog.done(ok: true, code: nil), "[JvmServer] web.done ok=true code=-")
        XCTAssertEqual(WebFlowLog.closed(view: "v1", known: true), "[JvmServer] web.close view=v1 known=yes")
        XCTAssertEqual(WebFlowLog.timeout(ms: 120_000), "[JvmServer] web.timeout ms=120000")
    }

    func testTheCallIdIsShortAndPlain() {
        let line = WebFlowLog.opened(call: "c7 /private/x https://h.example.invalid abcdefghijklmnop", url: "https://example.invalid/", hasUserAgent: true, visible: false, timeoutMs: 1)
        XCTAssertFalse(line.contains("/private"))
        XCTAssertFalse(line.contains("https://h"))
        XCTAssertLessThan(line.count, 120)
    }

    func testRefusalReasonsAreNamedWithoutTheAddress() {
        XCTAssertNil(ExtWebPolicy.refusalReason(for: "https://example.invalid/a"))
        XCTAssertNil(ExtWebPolicy.refusalReason(for: "about:blank"))
        XCTAssertEqual(ExtWebPolicy.refusalReason(for: "http://example.invalid/a"), "scheme")
        XCTAssertEqual(ExtWebPolicy.refusalReason(for: "https://user:pw@example.invalid/"), "credentials")
        XCTAssertEqual(ExtWebPolicy.refusalReason(for: "https://example.invalid:8443/"), "port")
        XCTAssertEqual(ExtWebPolicy.refusalReason(for: "https://127.0.0.1/"), "ip-literal")
        XCTAssertEqual(ExtWebPolicy.refusalReason(for: "https://printer.local/"), "local-name")
        XCTAssertEqual(ExtWebPolicy.refusalReason(for: "https://localhost/"), "local-name")
        XCTAssertEqual(ExtWebPolicy.refusalReason(for: "ftp://example.invalid/"), "scheme")
        XCTAssertEqual(ExtWebPolicy.refusalReason(for: "garbage"), "scheme")
        // the reason always agrees with the policy
        for u in ["https://example.invalid/", "http://x.invalid/", "https://127.0.0.1/", "https://a.local/", "about:blank", "garbage"] {
            XCTAssertEqual(ExtWebPolicy.refusalReason(for: u) == nil, ExtWebPolicy.allowsNavigation(to: u), u)
        }
    }
}

final class WebFlowHandlerLogTests: XCTestCase {
    static let ua = "Mozilla/5.0 Ostrel Test"
    var lines: [String] = []
    var finishSolve: [String: (WebSolveResult) -> Void] = [:]
    var solvedDone: (() -> Void)?
    var timers: [(seconds: Double, fire: () -> Void)] = []
    var clock = 100.0
    var handler: HostFrameHandler!
    /// The call the host has in flight; web.open has to belong to one.
    var callId = ""
    var shortCall: String { String(callId.prefix(12)) }

    override func setUp() {
        lines = []; finishSolve = [:]; solvedDone = nil; timers = []; clock = 100
        handler = HostFrameHandler(
            send: { _ in }, close: { _ in }, net: { _, _ in },
            web: WebHooks(expectedUserAgent: Self.ua,
                          open: { [unowned self] req, done in finishSolve[req.viewId] = done },
                          cancel: { _ in },
                          solved: { [unowned self] _, done in solvedDone = done },
                          afterDelay: { [unowned self] secs, fire in timers.append((secs, fire)) }),
            log: { [unowned self] in lines.append($0) }, now: { [unowned self] in clock })
        handler.start()
        feed(["v": 1, "t": "ready", "id": "hello"])
        handler.call(pkg: "p.q", method: "m", args: [], timeoutMs: 1000) { _ in }
        callId = lines.compactMap { line -> String? in
            guard let r = line.range(of: "rpc.call id=c[0-9a-f]{20}", options: .regularExpression) else { return nil }
            return String(line[r].dropFirst("rpc.call id=".count))
        }.first ?? ""
        lines = []
    }

    private func feed(_ o: [String: Any]) { handler.receive(try! JSONSerialization.data(withJSONObject: o)) }
    private func open(url: String = "https://www.example.invalid/series/x?token=zzz", ua: String? = WebFlowHandlerLogTests.ua) {
        var f: [String: Any] = ["v": 1, "t": "web.open", "id": "w1", "callId": callId, "url": url, "visible": false, "timeoutMs": 120_000, "sourceKey": "s1"]
        if let ua { f["userAgent"] = ua }
        feed(f)
    }
    private var flow: [String] { lines.filter { $0.contains("web.") && !$0.contains("] <- ") && !$0.contains("] -> ") } }
    private func cookie(_ name: String) -> ExtCookie { ExtCookie(name: name, value: "secretvalue", domain: ".example.invalid", path: "/", secure: true, httpOnly: true, expires: nil) }

    func testASolvedChallengeLeavesTheWholeStory() throws {
        open()
        let viewId = try XCTUnwrap(finishSolve.keys.first)
        clock += 4.2
        finishSolve[viewId]?(.solved(url: "https://www.example.invalid/series/x", cookies: [cookie("cf_clearance"), cookie("other"), ExtCookie(name: "insecure", value: "v", domain: ".example.invalid", path: "/", secure: false, httpOnly: false, expires: nil)]))
        clock += 0.13
        solvedDone?()
        XCTAssertEqual(flow, [
            "[JvmServer] web.open call=\(shortCall) host=example.invalid ua=yes visible=false timeoutMs=120000",
            "[JvmServer] web.policy allowed",
            "[JvmServer] web.view id=\(viewId) visible=false",
            "[JvmServer] web.result solved ms=4200",
            "[JvmServer] web.handoff total=3 kept=2 clearance=yes",
            "[JvmServer] web.ack waiting",
            "[JvmServer] web.ack ok ms=130",
            "[JvmServer] web.done ok=true code=-",
        ])
    }

    func testAChallengePageThatSetNoClearanceIsSaidSo() throws {
        open()
        let viewId = try XCTUnwrap(finishSolve.keys.first)
        finishSolve[viewId]?(.solved(url: "https://www.example.invalid/x", cookies: [cookie("other")]))
        XCTAssertTrue(flow.contains("[JvmServer] web.handoff total=1 kept=1 clearance=no"), flow.joined(separator: "\n"))
        XCTAssertEqual(flow.last, "[JvmServer] web.done ok=false code=internal")
    }

    func testAFailedSolveNamesTheCode() throws {
        open()
        let viewId = try XCTUnwrap(finishSolve.keys.first)
        clock += 120
        finishSolve[viewId]?(.failed(code: "timeout"))
        XCTAssertTrue(flow.contains("[JvmServer] web.result failed code=timeout ms=120000"))
        XCTAssertEqual(flow.last, "[JvmServer] web.done ok=false code=timeout")
    }

    func testTheAckTimeoutIsLogged() throws {
        open()
        let viewId = try XCTUnwrap(finishSolve.keys.first)
        finishSolve[viewId]?(.solved(url: "https://www.example.invalid/x", cookies: [cookie("cf_clearance")]))
        clock += 10
        timers.last?.fire()
        XCTAssertTrue(flow.contains("[JvmServer] web.ack timeout ms=10000"), flow.joined(separator: "\n"))
        XCTAssertEqual(flow.last, "[JvmServer] web.done ok=false code=internal")
    }

    func testEveryBlockedOpenSaysWhy() {
        open(ua: "Some other agent")
        XCTAssertTrue(flow.contains("[JvmServer] web.policy blocked reason=user-agent"), flow.joined(separator: "\n"))
        lines = []
        open(url: "http://www.example.invalid/")
        XCTAssertTrue(flow.contains("[JvmServer] web.policy blocked reason=url-scheme"), flow.joined(separator: "\n"))
        lines = []
        open(ua: nil)
        XCTAssertTrue(flow.contains("[JvmServer] web.policy blocked reason=user-agent"))
    }

    func testABusyHostIsLogged() throws {
        open()
        lines = []
        feed(["v": 1, "t": "web.open", "id": "w2", "callId": callId, "url": "https://www.example.invalid/y", "userAgent": Self.ua, "visible": false, "timeoutMs": 1000])
        XCTAssertTrue(flow.contains("[JvmServer] web.policy blocked reason=busy"), flow.joined(separator: "\n"))
    }

    func testCloseIsLoggedWithWhetherTheViewWasKnown() throws {
        open()
        let viewId = try XCTUnwrap(finishSolve.keys.first)
        lines = []
        feed(["v": 1, "t": "web.close", "id": "x1", "viewId": viewId])
        feed(["v": 1, "t": "web.close", "id": "x2", "viewId": "v99"])
        XCTAssertTrue(flow.contains("[JvmServer] web.close view=\(viewId) known=yes"), flow.joined(separator: "\n"))
        XCTAssertTrue(flow.contains("[JvmServer] web.close view=v99 known=no"))
    }

    func testNothingPrivateIsInTheStory() throws {
        open()
        let viewId = try XCTUnwrap(finishSolve.keys.first)
        finishSolve[viewId]?(.solved(url: "https://www.example.invalid/series/x", cookies: [cookie("cf_clearance")]))
        solvedDone?()
        let all = lines.joined(separator: "\n")
        for leak in ["secretvalue", "token=zzz", "series/x", "https://", "Mozilla"] { XCTAssertFalse(all.contains(leak), leak) }
    }
}
