import XCTest
@testable import JvmCore

/// Stands in for the jar side: records what the host sends and lets a test feed frames back.
final class FakeJvmBridge: JvmBridge {
    var startedWith: (port: Int, dataDir: String, token: String)?
    var portToReturn = 4242
    var failStart = false
    func start(port: Int, dataDir: String, token: String) throws -> Int {
        if failStart { throw JvmBridgeError.startFailed("boom") }
        startedWith = (port, dataDir, token)
        return portToReturn
    }
}

final class HostFrameHandlerTests: XCTestCase {
    var sent: [[String: Any]] = []
    var closed: [Int] = []
    var netRequests: [JvmNetRequest] = []
    var netReply: ((NetOutcome) -> Void)?
    var handler: HostFrameHandler!

    override func setUp() {
        sent = []; closed = []; netRequests = []; netReply = nil
        handler = HostFrameHandler(
            send: { [unowned self] data in sent.append(try! JSONSerialization.jsonObject(with: data) as! [String: Any]) },
            close: { [unowned self] code in closed.append(code) },
            net: { [unowned self] req, reply in netRequests.append(req); netReply = reply })
    }

    private func feed(_ obj: [String: Any]) { handler.receive(try! JSONSerialization.data(withJSONObject: obj)) }
    private func ready() { handler.start(); feed(["v": 1, "t": "ready", "id": "r", "server": "1", "libs": [14, 16], "maxCalls": 4]); sent = [] }

    func testBridgeStartReceivesTokenAndPortComesBack() throws {
        let bridge = FakeJvmBridge()
        XCTAssertEqual(try bridge.start(port: 0, dataDir: "/d", token: "t"), 4242)
        XCTAssertEqual(bridge.startedWith?.token, "t")
        bridge.failStart = true
        XCTAssertThrowsError(try bridge.start(port: 0, dataDir: "/d", token: "t"))
    }

    func testStartSendsHelloAndNothingElseUntilReady() {
        handler.start()
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(sent[0]["t"] as? String, "hello")
        XCTAssertEqual(sent[0]["v"] as? Int, 1)
        XCTAssertFalse(handler.isReady)
        var result: Result<Data, RpcError>?
        handler.call(pkg: "p", method: "popular", args: [], timeoutMs: 1000) { result = $0 }
        XCTAssertEqual(sent.count, 1, "no rpc before ready")
        if case .failure(let e)? = result { XCTAssertEqual(e.code, "internal") } else { XCTFail("expected failure") }
    }

    func testAJarErrorReplyIsNotAnsweredWithAnotherError() {
        ready()
        feed(["v": 1, "t": "err", "id": "trim-1", "code": "unsupported", "message": "unknown frame type"])
        XCTAssertTrue(sent.isEmpty, "answering an error with an error would bounce between the two sides forever")
        XCTAssertTrue(closed.isEmpty)
    }

    func testTheJarsTrimAnswerIsNotAnsweredWithAnError() {
        ready()
        handler.trimMemory()
        let id = sent.last?["id"] as? String ?? "t1"
        sent = []
        feed(["v": 1, "t": "trim.ok", "id": id])
        XCTAssertTrue(sent.isEmpty, "trim.ok is the answer to our request; an `err` back would only be noise for the jar")
        XCTAssertTrue(closed.isEmpty)
    }

    func testTrimMemoryAsksTheJarToDropCachesOnlyWhenItIsReady() {
        handler.start()
        sent = []
        handler.trimMemory()
        XCTAssertTrue(sent.isEmpty, "nothing but hello before ready")
        ready()
        handler.trimMemory()
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(sent[0]["t"] as? String, "trim")
        XCTAssertEqual(sent[0]["v"] as? Int, 1)
        XCTAssertFalse((sent[0]["id"] as? String ?? "").isEmpty)
    }

    func testReadyOpensTheHandler() {
        ready()
        XCTAssertTrue(handler.isReady)
        XCTAssertEqual(handler.maxCalls, 4)
    }

    func testFramesBeforeReadyCloseWith4400() {
        handler.start()
        feed(["v": 1, "t": "net.request", "id": "n", "callId": "c", "method": "GET", "url": "https://example.invalid/"])
        XCTAssertEqual(closed, [4400])
        XCTAssertTrue(netRequests.isEmpty)
    }

    func testBadFramesCloseTheSocket() {
        ready()
        handler.receive(Data("nope".utf8))
        handler.receive(Data(repeating: 0x20, count: FrameEnvelope.maxBytes + 1))
        XCTAssertEqual(closed, [4400, 4413])
    }

    func testCallSendsAFrameAndCompletesOnResult() throws {
        ready()
        var result: Result<Data, RpcError>?
        handler.call(pkg: "pkg.one", sourceKey: "s1", method: "popular", args: [1, "x"], timeoutMs: 5000) { result = $0 }
        let frame = try XCTUnwrap(sent.first)
        XCTAssertEqual(frame["t"] as? String, "rpc.call")
        XCTAssertEqual(frame["pkg"] as? String, "pkg.one")
        XCTAssertEqual(frame["method"] as? String, "popular")
        XCTAssertEqual(frame["timeoutMs"] as? Int, 5000)
        XCTAssertEqual(frame["args"] as? [AnyHashable], [1, "x"])
        XCTAssertEqual(frame["sourceKey"] as? String, "s1")
        let id = try XCTUnwrap(frame["id"] as? String)
        feed(["v": 1, "t": "rpc.result", "id": id, "ok": true, "value": ["items": [1, 2]]])
        guard case .success(let data)? = result else { return XCTFail("expected success") }
        XCTAssertEqual((try JSONSerialization.jsonObject(with: data) as? [String: Any])?["items"] as? [Int], [1, 2])
        feed(["v": 1, "t": "rpc.result", "id": id, "ok": true, "value": 1]) // duplicate is ignored
    }

    func testErrorResultCarriesCodeAndMessage() throws {
        ready()
        var result: Result<Data, RpcError>?
        handler.call(pkg: "p", method: "search", args: [], timeoutMs: 1000) { result = $0 }
        let id = try XCTUnwrap(sent.first?["id"] as? String)
        feed(["v": 1, "t": "rpc.result", "id": id, "ok": false, "error": ["code": "overloaded", "message": "x"]])
        if case .failure(let e)? = result { XCTAssertEqual(e, RpcError(code: "overloaded", message: "x")) } else { XCTFail() }
        XCTAssertTrue(handler.overloadedSeen)
    }

    func testTimeoutAbove120sIsRejectedWithoutSending() {
        ready()
        var result: Result<Data, RpcError>?
        handler.call(pkg: "p", method: "popular", args: [], timeoutMs: 120_001) { result = $0 }
        XCTAssertTrue(sent.isEmpty)
        if case .failure(let e)? = result { XCTAssertEqual(e.code, "bad_request") } else { XCTFail() }
    }

    func testHostDeadlineIsJarTimeoutPlusFiveSeconds() {
        XCTAssertEqual(HostFrameHandler.hostDeadlineMs(forJarTimeoutMs: 10_000), 15_000)
    }

    func testUnknownResultIdIsIgnored() {
        ready()
        feed(["v": 1, "t": "rpc.result", "id": "ghost", "ok": true, "value": 1])
        XCTAssertTrue(closed.isEmpty)
    }

    func testConnectionClosedFailsEveryPendingCall() {
        ready()
        var codes: [String] = []
        for _ in 0..<2 { handler.call(pkg: "p", method: "popular", args: [], timeoutMs: 1000) { if case .failure(let e) = $0 { codes.append(e.code) } } }
        handler.connectionClosed()
        XCTAssertEqual(codes, ["internal", "internal"])
        XCTAssertFalse(handler.isReady)
    }

    func testPingIsAnsweredWithPong() {
        ready()
        feed(["v": 1, "t": "ping", "id": "p1"])
        XCTAssertEqual(sent.first?["t"] as? String, "pong")
        XCTAssertEqual(sent.first?["id"] as? String, "p1")
    }

    func testNetRequestGoesToTheGatewayHandlerAndTheReplyIsSent() throws {
        ready()
        feed(["v": 1, "t": "net.request", "id": "n1", "callId": "c1", "method": "GET", "url": "https://example.invalid/a",
              "headers": [["Accept", "x"]], "timeoutMs": 3000])
        let req = try XCTUnwrap(netRequests.first)
        XCTAssertEqual(req.method, "GET"); XCTAssertEqual(req.url, "https://example.invalid/a"); XCTAssertEqual(req.callId, "c1")
        XCTAssertEqual(req.headers, [["Accept", "x"]])
        netReply?(.response(status: 200, headers: [["Content-Type", "text/html"], ["Content-Encoding", "gzip"], ["content-length", "9"]],
                            finalUrl: "https://example.invalid/a", bodyFile: "f1.bin", bytes: 9))
        let frame = try XCTUnwrap(sent.first)
        XCTAssertEqual(frame["t"] as? String, "net.response")
        XCTAssertEqual(frame["id"] as? String, "n1")
        XCTAssertEqual(frame["status"] as? Int, 200)
        XCTAssertEqual((frame["headers"] as? [[String]])?.map { $0[0] }, ["Content-Type"], "host drops Content-Encoding and Content-Length")
        XCTAssertEqual((frame["body"] as? [String: Any])?["file"] as? String, "f1.bin")
    }

    func testNetFailureBecomesNetErr() throws {
        ready()
        feed(["v": 1, "t": "net.request", "id": "n2", "callId": "c", "method": "POST", "url": "https://example.invalid/"])
        netReply?(.failure(code: "blocked", message: "private address"))
        XCTAssertEqual(sent.first?["t"] as? String, "net.err")
        XCTAssertEqual(sent.first?["code"] as? String, "blocked")
    }

    func testOtherMethodsAreRefusedWithoutReachingTheGateway() {
        ready()
        for m in ["PUT", "PATCH", "DELETE", "get", "CONNECT"] {
            feed(["v": 1, "t": "net.request", "id": "n-\(m)", "callId": "c", "method": m, "url": "https://example.invalid/"])
        }
        XCTAssertTrue(netRequests.isEmpty)
        XCTAssertEqual(sent.map { $0["code"] as? String }, Array(repeating: "unsupported_method", count: 5))
    }

    func testUnsafeBodyFileNamesAreRefused() {
        ready()
        feed(["v": 1, "t": "net.request", "id": "n3", "callId": "c", "method": "POST", "url": "https://example.invalid/", "body": ["file": "../../x"]])
        XCTAssertTrue(netRequests.isEmpty)
        XCTAssertEqual(sent.first?["code"] as? String, "blocked")
    }

    func testUnknownFrameTypeGetsAnErrAndSocketStaysOpen() {
        ready()
        feed(["v": 1, "t": "mystery", "id": "m"])
        XCTAssertEqual(sent.first?["t"] as? String, "err")
        XCTAssertEqual(sent.first?["code"] as? String, "unsupported")
        XCTAssertTrue(closed.isEmpty)
    }
}
