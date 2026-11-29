import XCTest
@testable import JvmCore

/// N-03: one oversized request from an extension must not take the whole channel down for every extension.
final class HostOversizedTests: XCTestCase {
    var sent: [[String: Any]] = []
    var closed: [Int] = []
    var netRequests: [JvmNetRequest] = []
    var handler: HostFrameHandler!

    override func setUp() {
        sent = []; closed = []; netRequests = []
        handler = HostFrameHandler(send: { [unowned self] d in sent.append(try! JSONSerialization.jsonObject(with: d) as! [String: Any]) },
                                   close: { [unowned self] c in closed.append(c) }, net: { [unowned self] r, _ in netRequests.append(r) })
        handler.start()
        feed(["v": 1, "t": "ready", "id": "hello"])
        sent = []
    }
    private func feed(_ o: [String: Any]) { handler.receive(try! JSONSerialization.data(withJSONObject: o)) }
    private func big(_ text: String) -> Data { Data(text.utf8) + Data(repeating: 0x61, count: FrameEnvelope.maxBytes + 10) }

    func testAnOversizedNetRequestIsAnsweredWithTooLargeAndTheChannelStays() {
        let head = #"{"v":1,"t":"net.request","id":"n7","callId":"c1","method":"GET","url":"https://example.invalid/"#
        handler.receive(big(head))
        XCTAssertEqual(closed, [])
        XCTAssertEqual(sent.last?["t"] as? String, "net.err")
        XCTAssertEqual(sent.last?["id"] as? String, "n7")
        XCTAssertEqual(sent.last?["code"] as? String, "too_large")
        XCTAssertTrue(netRequests.isEmpty)
    }

    func testTheChannelStillWorksAfterwards() {
        handler.receive(big(#"{"v":1,"t":"net.request","id":"n7","url":"x"#))
        sent = []
        feed(["v": 1, "t": "ping", "id": "p1"])
        XCTAssertEqual(sent.last?["t"] as? String, "pong")
        feed(["v": 1, "t": "net.request", "id": "n8", "callId": "c1", "method": "GET", "url": "https://example.invalid/", "timeoutMs": 1000])
        XCTAssertEqual(netRequests.count, 1)
    }

    func testTheIdMayComeBeforeTheType() {
        handler.receive(big(#"{"v":1,"id":"n9","t":"net.request","url":"x"#))
        XCTAssertEqual(sent.last?["id"] as? String, "n9")
        XCTAssertEqual(closed, [])
    }

    func testAnOversizedFrameOfAnyOtherKindStillClosesTheChannel() {
        handler.receive(big(#"{"v":1,"t":"rpc.result","id":"c1","ok":true,"value":"x"#))
        XCTAssertEqual(closed, [4413])
        XCTAssertTrue(sent.isEmpty)
    }

    func testAnOversizedFrameWithoutAUsableIdClosesTheChannel() {
        handler.receive(big(#"{"v":1,"t":"net.request","id":"../../x","url":"x"#))
        XCTAssertEqual(closed, [4413])
        closed = []
        handler.receive(big("not json at all"))
        XCTAssertEqual(closed, [4413])
    }

    func testAnIdFarIntoTheFrameIsNotSearchedFor() {
        // the header is at the front of a frame; text deep inside a string value must not pass for it
        handler.receive(big(#"{"v":1,"t":"net.request","url":""# + String(repeating: "a", count: 4000) + #"","id":"n5"}"#))
        XCTAssertEqual(closed, [4413])
    }

    func testTheRefusalIsLoggedWithoutAnythingPrivate() {
        var lines: [String] = []
        let h = HostFrameHandler(send: { _ in }, close: { _ in }, net: { _, _ in }, log: { lines.append($0) })
        h.start(); h.receive(try! JSONSerialization.data(withJSONObject: ["v": 1, "t": "ready", "id": "hello"]))
        lines = []
        h.receive(big(#"{"v":1,"t":"net.request","id":"n7","url":"https://secret.example.invalid/x"#))
        let all = lines.joined(separator: "\n")
        XCTAssertTrue(all.contains("net.request too large id=n7"), all)
        XCTAssertFalse(all.contains("secret"))
    }
}

/// The jar will name the package a net.request belongs to; the host checks it against the call it knows.
final class HostPackageClaimTests: XCTestCase {
    var sent: [[String: Any]] = []
    var netRequests: [JvmNetRequest] = []
    var handler: HostFrameHandler!

    override func setUp() {
        sent = []; netRequests = []
        handler = HostFrameHandler(send: { [unowned self] d in sent.append(try! JSONSerialization.jsonObject(with: d) as! [String: Any]) }, close: { _ in }, net: { [unowned self] r, _ in netRequests.append(r) })
        handler.start()
        feed(["v": 1, "t": "ready", "id": "hello"])
        sent = []
    }
    private func feed(_ o: [String: Any]) { handler.receive(try! JSONSerialization.data(withJSONObject: o)) }
    private func call(pkg: String) -> String {
        handler.call(pkg: pkg, method: "m", args: [], timeoutMs: 1000) { _ in }
        return sent.removeLast()["id"] as! String
    }
    private func net(_ id: String, call: String, package: String?, field: String = "pkg") {
        var f: [String: Any] = ["v": 1, "t": "net.request", "id": id, "callId": call, "method": "GET", "url": "https://example.invalid/", "timeoutMs": 1000]
        if let package { f[field] = package }
        feed(f)
    }

    func testARequestThatNamesTheRightPackageIsAccepted() {
        let c = call(pkg: "com.example.one")
        net("n1", call: c, package: "com.example.one")
        XCTAssertEqual(netRequests.count, 1)
    }

    func testARequestThatNamesAnotherPackageIsRefused() {
        let c = call(pkg: "com.example.one")
        net("n1", call: c, package: "com.example.two")
        XCTAssertTrue(netRequests.isEmpty)
        XCTAssertEqual(sent.last?["t"] as? String, "net.err")
        XCTAssertEqual(sent.last?["code"] as? String, "blocked")
    }

    func testARequestForACallTheHostDoesNotKnowIsRefusedWhenItNamesAPackage() {
        net("n1", call: "c-made-up", package: "com.example.one")
        XCTAssertTrue(netRequests.isEmpty)
        XCTAssertEqual(sent.last?["code"] as? String, "blocked")
    }

    func testWithoutAPackageFieldNothingChanges() {
        let c = call(pkg: "com.example.one")
        net("n1", call: c, package: nil)
        XCTAssertEqual(netRequests.count, 1)
    }

    func testAPackageThatIsNotAPlainIdIsRefused() {
        let c = call(pkg: "com.example.one")
        net("n1", call: c, package: "../x")
        XCTAssertTrue(netRequests.isEmpty)
    }

    func testTheOldFieldNameIsIgnored() {
        // the jar says `pkg`; a frame that says `package` instead is not checked (and not trusted either): it behaves as one without a claim
        let c = call(pkg: "com.example.one")
        net("n1", call: c, package: "com.example.two", field: "package")
        XCTAssertEqual(netRequests.count, 1)
    }

    func testARequestForACallOfAnotherPackageIsRefusedWhateverItClaims() {
        let c = call(pkg: "com.example.one")
        net("n1", call: c, package: "com.example.two")
        XCTAssertTrue(netRequests.isEmpty)
        XCTAssertEqual(sent.last?["code"] as? String, "blocked")
    }
}

/// web.open names its package too: a view for a call of another package is refused.
final class HostWebPackageTests: XCTestCase {
    static let ua = "Mozilla/5.0 Ostrel Test"
    var sent: [[String: Any]] = []
    var opened: [WebOpenRequest] = []
    var handler: HostFrameHandler!

    override func setUp() {
        sent = []; opened = []
        handler = HostFrameHandler(send: { [unowned self] d in sent.append(try! JSONSerialization.jsonObject(with: d) as! [String: Any]) }, close: { _ in }, net: { _, _ in },
                                   web: WebHooks(expectedUserAgent: Self.ua, open: { [unowned self] r, _ in opened.append(r) }, cancel: { _ in }, solved: { _, _ in }, afterDelay: { _, _ in }))
        handler.start()
        handler.receive(try! JSONSerialization.data(withJSONObject: ["v": 1, "t": "ready", "id": "hello"]))
        sent = []
    }
    private func call(pkg: String) -> String { handler.call(pkg: pkg, method: "m", args: [], timeoutMs: 1000) { _ in }; return sent.removeLast()["id"] as! String }
    private func open(call: String, pkg: String?, id: String = "w1") {
        var f: [String: Any] = ["v": 1, "t": "web.open", "id": id, "callId": call, "url": "https://example.invalid/a", "userAgent": Self.ua, "visible": false, "timeoutMs": 1000]
        if let pkg { f["pkg"] = pkg }
        handler.receive(try! JSONSerialization.data(withJSONObject: f))
    }

    func testTheRightPackageOpensAView() {
        open(call: call(pkg: "com.example.one"), pkg: "com.example.one")
        XCTAssertEqual(opened.count, 1)
    }

    func testAnotherPackageIsRefusedWithWebErrBlocked() {
        open(call: call(pkg: "com.example.one"), pkg: "com.example.two")
        XCTAssertTrue(opened.isEmpty)
        XCTAssertEqual(sent.last?["t"] as? String, "web.err")
        XCTAssertEqual(sent.last?["code"] as? String, "blocked")
    }

    func testAPackageThatIsNotAPlainIdIsRefused() {
        open(call: call(pkg: "com.example.one"), pkg: "../x")
        XCTAssertTrue(opened.isEmpty)
    }

    func testWithoutAPackageFieldNothingChanges() {
        open(call: call(pkg: "com.example.one"), pkg: nil)
        XCTAssertEqual(opened.count, 1)
    }
}

