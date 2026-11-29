import XCTest
@testable import JvmCore

final class HostWebFramesTests: XCTestCase {
    static let ua = "Mozilla/5.0 Ostrel Test"
    var sent: [[String: Any]] = []
    var opened: [WebOpenRequest] = []
    var finishSolve: [String: (WebSolveResult) -> Void] = [:]
    var cancelled: [String] = []
    var solvedEvents: [WebSolved] = []
    var solvedDone: (() -> Void)?
    var timers: [(seconds: Double, fire: () -> Void)] = []
    var handler: HostFrameHandler!

    override func setUp() {
        sent = []; opened = []; finishSolve = [:]; cancelled = []; solvedEvents = []; solvedDone = nil; timers = []; runningCalls = [:]
        handler = HostFrameHandler(
            send: { [unowned self] d in sent.append(try! JSONSerialization.jsonObject(with: d) as! [String: Any]) },
            close: { _ in },
            net: { _, _ in },
            web: WebHooks(
                expectedUserAgent: Self.ua,
                open: { [unowned self] req, done in opened.append(req); finishSolve[req.viewId] = done },
                cancel: { [unowned self] id in cancelled.append(id) },
                solved: { [unowned self] s, done in solvedEvents.append(s); solvedDone = done },
                afterDelay: { [unowned self] secs, fire in timers.append((secs, fire)) }))
        handler.start()
        feed(["v": 1, "t": "ready", "id": "r", "server": "1", "libs": [], "maxCalls": 4])
        sent = []
    }

    private func feed(_ o: [String: Any]) { handler.receive(try! JSONSerialization.data(withJSONObject: o)) }
    /// The call names these tests use stand for calls the host really has in flight (web.open must belong to one).
    private var runningCalls: [String: String] = [:]
    private func running(_ name: String) -> String {
        if name.range(of: "^c[0-9a-f]{20}$", options: .regularExpression) != nil { return name }
        if let id = runningCalls[name] { return id }
        handler.call(pkg: "p.q", method: "m", args: [], timeoutMs: 1000) { _ in }
        let id = sent.removeLast()["id"] as! String
        runningCalls[name] = id
        return id
    }
    private func open(id: String = "w1", call: String = "c1", url: String = "https://example.invalid/a", ua: String? = HostWebFramesTests.ua, visible: Bool = false) {
        var f: [String: Any] = ["v": 1, "t": "web.open", "id": id, "callId": running(call), "url": url, "visible": visible, "timeoutMs": 30_000, "sourceKey": "s1"]
        if let ua { f["userAgent"] = ua }
        feed(f)
    }
    private func cookie(_ name: String, _ domain: String) -> ExtCookie {
        ExtCookie(name: name, value: "v", domain: domain, path: "/", secure: true, httpOnly: true, expires: nil)
    }

    func testWithoutAWebViewTheFrameIsUnsupported() {
        let h = HostFrameHandler(send: { [unowned self] d in sent.append(try! JSONSerialization.jsonObject(with: d) as! [String: Any]) }, close: { _ in }, net: { _, _ in })
        h.start(); h.receive(try! JSONSerialization.data(withJSONObject: ["v": 1, "t": "ready", "id": "r"])); sent = []
        h.receive(try! JSONSerialization.data(withJSONObject: ["v": 1, "t": "web.open", "id": "w", "callId": "c", "url": "https://example.invalid/", "userAgent": "x"]))
        XCTAssertEqual(sent.first?["t"] as? String, "web.err")
        XCTAssertEqual(sent.first?["code"] as? String, "unsupported")
    }

    func testValidOpenIsAcknowledgedAndHandedToTheWebView() throws {
        open(visible: true)
        let ack = try XCTUnwrap(sent.first)
        XCTAssertEqual(ack["t"] as? String, "web.opened")
        XCTAssertEqual(ack["id"] as? String, "w1")
        let viewId = try XCTUnwrap(ack["viewId"] as? String)
        let req = try XCTUnwrap(opened.first)
        XCTAssertEqual(req.viewId, viewId)
        XCTAssertEqual(req.url, "https://example.invalid/a")
        XCTAssertEqual(req.userAgent, Self.ua)
        XCTAssertFalse(req.visible) // the host decides, and a first attempt is always hidden (S-01)
        XCTAssertEqual(req.timeoutMs, 30_000)
    }

    func testUserAgentMustBePresentAndEqualToTheHostConstant() {
        open(id: "a", ua: nil)
        open(id: "b", ua: "Mozilla/5.0 Something Else")
        XCTAssertTrue(opened.isEmpty)
        XCTAssertEqual(sent.map { $0["code"] as? String }, ["blocked", "blocked"])
    }

    func testUrlsOutsideThePolicyAreBlocked() {
        for (i, u) in ["http://example.invalid/", "https://127.0.0.1/", "https://localhost/", "file:///x"].enumerated() { open(id: "u\(i)", call: "c\(i)", url: u) }
        XCTAssertTrue(opened.isEmpty)
        XCTAssertEqual(sent.map { $0["code"] as? String }, Array(repeating: "blocked", count: 4))
    }

    func testSolveHandsFilteredCookiesToCoreAndAnswersOnlyAfterCoreStoredThem() throws {
        open()
        let viewId = try XCTUnwrap(opened.first?.viewId)
        sent = []
        finishSolve[viewId]?(.solved(url: "https://example.invalid/a", cookies: [cookie("cf_clearance", ".example.invalid"), cookie("x", "other.invalid")]))
        let ev = try XCTUnwrap(solvedEvents.first)
        XCTAssertEqual(ev.sourceKey, "s1")
        XCTAssertEqual(ev.url, "https://example.invalid/a")
        XCTAssertEqual(ev.cookies.map(\.name), ["cf_clearance"], "cookies for other hosts never reach core")
        XCTAssertTrue(sent.isEmpty, "no web.done until core has stored the cookies")
        solvedDone?()
        XCTAssertEqual(sent.first?["t"] as? String, "web.done")
        XCTAssertEqual(sent.first?["ok"] as? Bool, true)
        XCTAssertEqual(sent.first?["viewId"] as? String, viewId)
    }

    func testMissingAckFailsTheSolveAfterTheTimeoutAndALateAckIsIgnored() throws {
        XCTAssertEqual(HostFrameHandler.solvedAckTimeoutSeconds, 10)
        open()
        let viewId = try XCTUnwrap(opened.first?.viewId)
        sent = []
        finishSolve[viewId]?(.solved(url: "https://example.invalid/a", cookies: [cookie("cf_clearance", "example.invalid")]))
        XCTAssertEqual(timers.map(\.seconds), [HostFrameHandler.solvedAckTimeoutSeconds])
        XCTAssertTrue(sent.isEmpty)
        timers[0].fire()
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(sent[0]["ok"] as? Bool, false)
        XCTAssertEqual(sent[0]["code"] as? String, "internal")
        solvedDone?()
        timers[0].fire()
        XCTAssertEqual(sent.count, 1, "a late ack, or the timer firing again, sends nothing more")
        open(id: "w2", call: "c2")
        XCTAssertEqual(opened.count, 2, "the host is free again")
    }

    func testAckInTimeMakesTheTimerHarmless() throws {
        open()
        let viewId = try XCTUnwrap(opened.first?.viewId)
        finishSolve[viewId]?(.solved(url: "https://example.invalid/a", cookies: [cookie("cf_clearance", "example.invalid")]))
        solvedDone?()
        sent = []
        timers[0].fire()
        XCTAssertTrue(sent.isEmpty)
    }

    func testSolveWithoutAClearanceCookieAfterFilteringFails() throws {
        open()
        let viewId = try XCTUnwrap(opened.first?.viewId)
        sent = []
        finishSolve[viewId]?(.solved(url: "https://example.invalid/a", cookies: [cookie("x", "other.invalid")]))
        XCTAssertTrue(solvedEvents.isEmpty)
        XCTAssertEqual(sent.first?["ok"] as? Bool, false)
        XCTAssertEqual(sent.first?["code"] as? String, "internal")
    }

    func testFailureIsReportedWithItsCodeAndFreesTheHost() throws {
        open()
        finishSolve[try XCTUnwrap(opened.first?.viewId)]?(.failed(code: "timeout"))
        let done = try XCTUnwrap(sent.last)
        XCTAssertEqual(done["t"] as? String, "web.done")
        XCTAssertEqual(done["ok"] as? Bool, false)
        XCTAssertEqual(done["code"] as? String, "timeout")
        open(id: "w2", call: "c2")
        XCTAssertEqual(opened.count, 2)
    }

    func testOneSolvePerHostAndTwoAttemptsPerCall() throws {
        open(id: "w1", call: "c1")
        open(id: "w2", call: "c2")
        XCTAssertEqual(sent.last?["code"] as? String, "busy")
        open(id: "w3", call: "c3", url: "https://other.invalid/")
        XCTAssertEqual(opened.count, 2)
        finishSolve[opened[0].viewId]?(.failed(code: "timeout"))
        open(id: "w4", call: "c1")
        finishSolve[opened.last!.viewId]?(.failed(code: "timeout"))
        sent = []
        open(id: "w5", call: "c1")
        XCTAssertEqual(sent.last?["code"] as? String, "busy")
    }

    func testWebCloseCancelsTheViewAndSendsNothingBack() throws {
        open()
        let viewId = try XCTUnwrap(opened.first?.viewId)
        sent = []
        feed(["v": 1, "t": "web.close", "id": "x", "viewId": viewId])
        XCTAssertEqual(cancelled, [viewId])
        finishSolve[viewId]?(.failed(code: "aborted"))
        XCTAssertTrue(sent.isEmpty)
        feed(["v": 1, "t": "web.close", "id": "y", "viewId": "nope"])
        XCTAssertEqual(sent.first?["code"] as? String, "not_found")
    }

    func testViewsAreClosedWhenTheirCallEndsOrTheConnectionDrops() throws {
        var callId: String?
        handler.call(pkg: "p", method: "m", args: [], timeoutMs: 1000) { _ in }
        callId = sent.last?["id"] as? String
        sent = []
        open(call: try XCTUnwrap(callId))
        let viewId = try XCTUnwrap(opened.first?.viewId)
        feed(["v": 1, "t": "rpc.result", "id": try XCTUnwrap(callId), "ok": true, "value": 1])
        XCTAssertEqual(cancelled, [viewId])

        open(id: "w9", call: "c9", url: "https://second.invalid/")
        let second = try XCTUnwrap(opened.last?.viewId)
        handler.connectionClosed()
        XCTAssertTrue(cancelled.contains(second))
    }

    func testCookieFramesAndEvalAreNotUsed() {
        feed(["v": 1, "t": "cookie.get", "id": "k1", "url": "https://example.invalid/"])
        feed(["v": 1, "t": "cookie.set", "id": "k2", "url": "https://example.invalid/", "cookies": []])
        feed(["v": 1, "t": "web.eval", "id": "e1", "viewId": "v1", "script": "1"])
        XCTAssertEqual(sent.map { $0["t"] as? String }, ["cookie.err", "cookie.err", "web.err"])
        XCTAssertEqual(sent.map { $0["code"] as? String }, ["unsupported", "unsupported", "unsupported"])
    }
}
