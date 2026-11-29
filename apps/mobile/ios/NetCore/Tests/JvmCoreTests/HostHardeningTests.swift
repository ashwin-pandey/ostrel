import XCTest
@testable import JvmCore

/// The host side of the security review (S-01, S-03, S-04, and the rpc ids of N-02): what a hostile or buggy jar can ask for.
final class HostHardeningTests: XCTestCase {
    static let ua = "Mozilla/5.0 Ostrel Test"
    var sent: [[String: Any]] = []
    var opened: [WebOpenRequest] = []
    var finishSolve: [String: (WebSolveResult) -> Void] = [:]
    var netReplies: [String: (NetOutcome) -> Void] = [:]
    var netRequests: [JvmNetRequest] = []
    var handler: HostFrameHandler!

    override func setUp() {
        sent = []; opened = []; finishSolve = [:]; netReplies = [:]; netRequests = []
        handler = HostFrameHandler(
            send: { [unowned self] d in sent.append(try! JSONSerialization.jsonObject(with: d) as! [String: Any]) },
            close: { _ in },
            net: { [unowned self] req, reply in netRequests.append(req); netReplies[req.id] = reply },
            web: WebHooks(expectedUserAgent: Self.ua, open: { [unowned self] req, done in opened.append(req); finishSolve[req.viewId] = done },
                          cancel: { _ in }, solved: { _, _ in }, afterDelay: { _, _ in }))
        handler.start()
        feed(["v": 1, "t": "ready", "id": "hello", "server": "1", "libs": ["1.4"], "maxCalls": 4])
        sent = []
    }

    private func feed(_ o: [String: Any]) { handler.receive(try! JSONSerialization.data(withJSONObject: o)) }
    /// A call the host really has in flight, and its id.
    @discardableResult private func runningCall() -> String {
        handler.call(pkg: "p.q", method: "m", args: [], timeoutMs: 1000) { _ in }
        return sent.removeLast()["id"] as! String
    }
    private func openWeb(id: String = "w1", call: String, visible: Bool = false, url: String = "https://example.invalid/a") {
        feed(["v": 1, "t": "web.open", "id": id, "callId": call, "url": url, "userAgent": Self.ua, "visible": visible, "timeoutMs": 30_000])
    }
    private func lastErr() -> (t: String, code: String)? { (sent.last?["t"] as? String).flatMap { t in (sent.last?["code"] as? String).map { (t, $0) } } }

    // MARK: rpc ids

    func testRpcIdsAreRandomAndUnique() {
        var ids = Set<String>()
        for _ in 0..<60 { ids.insert(runningCall()) }
        XCTAssertEqual(ids.count, 60)
        for id in ids { XCTAssertNotNil(id.range(of: "^c[0-9a-f]{20}$", options: .regularExpression), id) }
    }

    func testEveryRequestTypeUsesTheRandomIds() throws {
        handler.loadApk(pkg: "a.b", file: "r.apk", sha256: String(repeating: "ab", count: 32)) { _ in }
        handler.inspectApk(file: "r.apk") { _ in }
        handler.unloadApk(pkg: "a.b") { _ in }
        for f in sent { XCTAssertNotNil((f["id"] as? String)?.range(of: "^c[0-9a-f]{20}$", options: .regularExpression), "\(f)") }
    }

    // MARK: S-01 web.open belongs to a running call, and the host decides whether a view is visible

    func testAWebOpenForACallTheHostDoesNotKnowIsRefused() {
        openWeb(call: "c1")
        XCTAssertEqual(lastErr()?.t, "web.err")
        XCTAssertEqual(lastErr()?.code, "blocked")
        XCTAssertTrue(opened.isEmpty)
    }

    func testAWebOpenForARunningCallIsAccepted() {
        let call = runningCall()
        openWeb(call: call)
        XCTAssertEqual(sent.last?["t"] as? String, "web.opened")
        XCTAssertEqual(opened.count, 1)
    }

    func testOnceTheCallHasEndedItsIdOpensNothing() throws {
        let call = runningCall()
        feed(["v": 1, "t": "rpc.result", "id": call, "ok": true, "value": NSNull()])
        sent = []
        openWeb(call: call)
        XCTAssertEqual(lastErr()?.code, "blocked")
        XCTAssertTrue(opened.isEmpty)
    }

    func testNewIdsCannotRestartTheAttemptLimit() {
        // every id has to be one the host handed out, so the two-attempt limit of a call cannot be reset with a made-up id
        let call = runningCall()
        openWeb(id: "w1", call: call)
        finishSolve.values.first?(.failed(code: "timeout"))
        openWeb(id: "w2", call: call, url: "https://other.invalid/")
        finishSolve.values.sorted { _, _ in true }.last?(.failed(code: "timeout"))
        sent = []
        openWeb(id: "w3", call: call, url: "https://third.invalid/")
        XCTAssertEqual(lastErr()?.code, "busy")
        openWeb(id: "w4", call: "c-made-up-1", url: "https://fourth.invalid/")
        XCTAssertEqual(lastErr()?.code, "blocked")
    }

    func testTheJarCannotMakeTheFirstAttemptVisible() {
        let call = runningCall()
        openWeb(call: call, visible: true)
        XCTAssertEqual(opened.first?.visible, false)
    }

    func testAVisibleViewIsPossibleOnlyForARetryAfterAHiddenAttemptFailed() {
        let call = runningCall()
        openWeb(id: "w1", call: call, visible: true)
        finishSolve.values.first?(.failed(code: "timeout"))
        openWeb(id: "w2", call: call, visible: true)
        XCTAssertEqual(opened.count, 2)
        XCTAssertEqual(opened.last?.visible, true)
        let hidden = runningCall()
        openWeb(id: "w3", call: hidden, visible: false, url: "https://other.invalid/")
        XCTAssertEqual(opened.last?.visible, false)
    }

    // MARK: S-03 net.request in flight

    private func net(_ id: String, call: String) {
        feed(["v": 1, "t": "net.request", "id": id, "callId": call, "method": "GET", "url": "https://example.invalid/\(id)", "timeoutMs": 1000])
    }
    private func errCode(of id: String) -> String? { sent.last { ($0["id"] as? String) == id && ($0["t"] as? String) == "net.err" }?["code"] as? String }

    func testAtMostEightRequestsPerCallAreInFlight() {
        let call = runningCall()
        for i in 0..<8 { net("n\(i)", call: call) }
        XCTAssertEqual(netRequests.count, 8)
        net("n8", call: call)
        XCTAssertEqual(netRequests.count, 8)
        XCTAssertEqual(errCode(of: "n8"), "blocked")
    }

    func testAnAnsweredRequestFreesItsSlot() {
        let call = runningCall()
        for i in 0..<8 { net("n\(i)", call: call) }
        netReplies["n0"]?(.failure(code: "network", message: "x"))
        net("n9", call: call)
        XCTAssertEqual(netRequests.count, 9)
    }

    func testAnAbortedRequestFreesItsSlot() {
        let call = runningCall()
        for i in 0..<8 { net("n\(i)", call: call) }
        feed(["v": 1, "t": "net.abort", "id": "a1", "target": "n3"])
        net("n9", call: call)
        XCTAssertEqual(netRequests.count, 9)
    }

    func testAtMostThirtyTwoRequestsInAllAreInFlight() {
        let calls = (0..<5).map { _ in runningCall() }
        var n = 0
        for call in calls.prefix(4) { for _ in 0..<8 { net("n\(n)", call: call); n += 1 } }
        XCTAssertEqual(netRequests.count, 32)
        net("n32", call: calls[4])
        XCTAssertEqual(netRequests.count, 32)
        XCTAssertEqual(errCode(of: "n32"), "blocked")
    }

    func testAClosedConnectionForgetsTheCounts() {
        let call = runningCall()
        for i in 0..<8 { net("n\(i)", call: call) }
        handler.connectionClosed()
        XCTAssertEqual(handler.netInFlightCount, 0)
    }

    // MARK: S-04 what the jar says in ready

    private func ready(_ f: [String: Any]) -> HostFrameHandler {
        let h = HostFrameHandler(send: { _ in }, close: { _ in }, net: { _, _ in })
        h.start()
        h.receive(try! JSONSerialization.data(withJSONObject: ["v": 1, "t": "ready", "id": "hello"].merging(f) { $1 }))
        return h
    }

    func testMaxCallsIsClampedToOneThroughEight() {
        XCTAssertEqual(ready(["maxCalls": 0]).maxCalls, 1)
        XCTAssertEqual(ready(["maxCalls": -5]).maxCalls, 1)
        XCTAssertEqual(ready(["maxCalls": 999_999]).maxCalls, 8)
        XCTAssertEqual(ready(["maxCalls": 3]).maxCalls, 3)
    }

    func testMaxCallsDefaultsToFourWhenMissingOrNotANumber() {
        XCTAssertEqual(ready([:]).maxCalls, 4)
        XCTAssertEqual(ready(["maxCalls": "many"]).maxCalls, 4)
        XCTAssertEqual(ready(["maxCalls": 2.5]).maxCalls, 4)
    }

    func testLibsAreReadAsVersionStrings() {
        XCTAssertEqual(ready(["libs": ["1.4", "1.5", "1.6"]]).libs, ["1.4", "1.5", "1.6"])
    }

    func testLibsDropAnythingThatIsNotAPlainVersionAndAreCapped() {
        XCTAssertEqual(ready(["libs": ["1.4", 5, "x/y", "../1", "", String(repeating: "1", count: 40), "1.5"]]).libs, ["1.4", "1.5"])
        XCTAssertEqual(ready(["libs": (0..<100).map { "1.\($0)" }]).libs.count, 16)
        XCTAssertEqual(ready(["libs": "1.4"]).libs, [])
    }
}
