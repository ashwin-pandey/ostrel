import XCTest
@testable import JvmCore

/// A challenge solve must not count against the call's own clock (core pauses its clock; the jar pauses its own; this is the host's).
final class CallDeadlineTests: XCTestCase {
    func testWithoutASolveTheDeadlineIsTheCallTimeoutPlusFiveSeconds() {
        let d = CallDeadline(startedAt: 100, timeoutMs: 45_000)
        XCTAssertFalse(d.expired(at: 100 + 49.9))
        XCTAssertTrue(d.expired(at: 100 + 50))
    }

    func testTheClockStandsStillWhileASolveRuns() {
        var d = CallDeadline(startedAt: 0, timeoutMs: 45_000)
        d.solveStarted(at: 10)
        XCTAssertFalse(d.expired(at: 100)) // 90 s of solving: only 10 s of work so far
        d.solveEnded(at: 100)
        XCTAssertFalse(d.expired(at: 100 + 39.9)) // 10 + 39.9 = 49.9 s of work
        XCTAssertTrue(d.expired(at: 100 + 40))
    }

    func testASolveOf100SecondsWithA45SecondBudgetFinishesNormally() {
        var d = CallDeadline(startedAt: 0, timeoutMs: 45_000)
        d.solveStarted(at: 5)
        XCTAssertFalse(d.expired(at: 105))
        d.solveEnded(at: 105)
        XCTAssertFalse(d.expired(at: 110)) // 10 s of work in all
    }

    func testEachSolveStopsTheClockForAtMost120Seconds() {
        var d = CallDeadline(startedAt: 0, timeoutMs: 45_000)
        d.solveStarted(at: 0)
        XCTAssertFalse(d.expired(at: 120)) // paused for the whole 120 s
        XCTAssertFalse(d.expired(at: 120 + 49.9)) // then the clock runs again
        XCTAssertTrue(d.expired(at: 120 + 50))
        d.solveEnded(at: 400) // a solve that was already past its cap adds nothing more
        XCTAssertTrue(d.expired(at: 400))
    }

    func testOnlyTheFirstTwoSolvesOfACallStopTheClock() {
        var d = CallDeadline(startedAt: 0, timeoutMs: 45_000)
        d.solveStarted(at: 0); d.solveEnded(at: 60)
        d.solveStarted(at: 60); d.solveEnded(at: 120)
        d.solveStarted(at: 120) // the third: not paused
        XCTAssertFalse(d.expired(at: 120 + 49.9))
        XCTAssertTrue(d.expired(at: 120 + 50))
        XCTAssertEqual(CallDeadline.maxSolves, 2)
        XCTAssertEqual(CallDeadline.maxSolveSeconds, 120)
    }

    func testARepeatedStartOrEndIsIgnored() {
        var d = CallDeadline(startedAt: 0, timeoutMs: 45_000)
        d.solveEnded(at: 5) // an end without a start
        d.solveStarted(at: 10); d.solveStarted(at: 20) // a second start of a solve that is already running
        d.solveEnded(at: 30)
        d.solveEnded(at: 40)
        XCTAssertFalse(d.expired(at: 30 + 29.9)) // 10 s of work before the solve, then 20 s of solving counted from the first start... clock resumes at 30
        XCTAssertTrue(d.expired(at: 30 + 40 + 1))
    }

    func testTheTimeoutIsClampedToTheProtocolRange() {
        XCTAssertFalse(CallDeadline(startedAt: 0, timeoutMs: 5_000_000).expired(at: 124.9))
        XCTAssertTrue(CallDeadline(startedAt: 0, timeoutMs: 5_000_000).expired(at: 125))
    }
}

final class SolveStateTests: XCTestCase {
    static let ua = "Mozilla/5.0 Ostrel Test"
    var sent: [[String: Any]] = []
    var states: [SolveState] = []
    var finishSolve: [String: (WebSolveResult) -> Void] = [:]
    var solvedDone: (() -> Void)?
    var handler: HostFrameHandler!

    override func setUp() {
        sent = []; states = []; finishSolve = [:]; solvedDone = nil
        handler = HostFrameHandler(
            send: { [unowned self] d in sent.append(try! JSONSerialization.jsonObject(with: d) as! [String: Any]) }, close: { _ in }, net: { _, _ in },
            web: WebHooks(expectedUserAgent: Self.ua, open: { [unowned self] r, done in finishSolve[r.viewId] = done }, cancel: { _ in },
                          solved: { [unowned self] _, done in solvedDone = done }, afterDelay: { _, _ in }))
        handler.onSolveState = { [unowned self] in states.append($0) }
        handler.start()
        feed(["v": 1, "t": "ready", "id": "hello"])
        sent = []
    }
    private func feed(_ o: [String: Any]) { handler.receive(try! JSONSerialization.data(withJSONObject: o)) }
    private func call() -> String { handler.call(pkg: "p.q", method: "m", args: [], timeoutMs: 1000) { _ in }; return sent.removeLast()["id"] as! String }
    private func open(_ call: String, id: String = "w1", url: String = "https://www.example.invalid/x") {
        feed(["v": 1, "t": "web.open", "id": id, "callId": call, "url": url, "userAgent": Self.ua, "visible": false, "timeoutMs": 60_000])
    }
    private func cookie(_ name: String) -> ExtCookie { ExtCookie(name: name, value: "v", domain: ".example.invalid", path: "/", secure: true, httpOnly: false, expires: nil) }

    func testAnAcceptedWebOpenStartsASolveForItsCall() {
        let c = call()
        open(c)
        XCTAssertEqual(states, [SolveState(callId: c, state: .started)])
    }

    func testARefusedWebOpenStartsNothing() {
        feed(["v": 1, "t": "web.open", "id": "w1", "callId": "c-made-up", "url": "https://www.example.invalid/x", "userAgent": Self.ua, "visible": false, "timeoutMs": 1000])
        XCTAssertTrue(states.isEmpty)
    }

    func testASolveEndsWhenWebDoneIsSent() throws {
        let c = call()
        open(c)
        let viewId = try XCTUnwrap(finishSolve.keys.first)
        finishSolve[viewId]?(.solved(url: "https://www.example.invalid/x", cookies: [cookie("cf_clearance")]))
        XCTAssertEqual(states.count, 1) // waiting for core's ack: the solve is still running
        solvedDone?()
        XCTAssertEqual(states, [SolveState(callId: c, state: .started), SolveState(callId: c, state: .ended)])
    }

    func testAFailedSolveEnds() throws {
        let c = call()
        open(c)
        finishSolve.values.first?(.failed(code: "timeout"))
        XCTAssertEqual(states.last, SolveState(callId: c, state: .ended))
    }

    func testAClosedViewEndsTheSolveOnce() throws {
        let c = call()
        open(c)
        let viewId = try XCTUnwrap(finishSolve.keys.first)
        feed(["v": 1, "t": "web.close", "id": "x1", "viewId": viewId])
        XCTAssertEqual(states, [SolveState(callId: c, state: .started), SolveState(callId: c, state: .ended)])
        finishSolve[viewId]?(.failed(code: "aborted")) // the view reports back after it was closed: nothing more
        XCTAssertEqual(states.count, 2)
    }

    func testTheEndOfTheCallEndsItsSolve() {
        let c = call()
        open(c)
        feed(["v": 1, "t": "rpc.result", "id": c, "ok": true, "value": NSNull()])
        XCTAssertEqual(states.last, SolveState(callId: c, state: .ended))
        XCTAssertEqual(states.filter { $0.state == .ended }.count, 1)
    }

    func testTheConnectionClosingEndsEverySolve() {
        let a = call(), b = call()
        open(a, id: "w1")
        open(b, id: "w2", url: "https://other.example.invalid/y")
        handler.connectionClosed()
        XCTAssertEqual(Set(states.filter { $0.state == .ended }.map(\.callId)), [a, b])
        XCTAssertEqual(states.filter { $0.state == .ended }.count, 2)
    }
}
