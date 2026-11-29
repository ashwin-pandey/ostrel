import XCTest
@testable import JvmCore

final class HostNetBridgeTests: XCTestCase {
    var sent: [[String: Any]] = []
    var requests: [JvmNetRequest] = []
    var replies: [String: (NetOutcome) -> Void] = [:]
    var aborted: [String] = []
    var handler: HostFrameHandler!

    override func setUp() {
        sent = []; requests = []; replies = [:]; aborted = []
        handler = HostFrameHandler(
            send: { [unowned self] d in sent.append(try! JSONSerialization.jsonObject(with: d) as! [String: Any]) },
            close: { _ in },
            net: { [unowned self] req, reply in requests.append(req); replies[req.id] = reply },
            netAbort: { [unowned self] id in aborted.append(id) })
        handler.start()
        feed(["v": 1, "t": "ready", "id": "r"])
        sent = []
    }

    private func feed(_ o: [String: Any]) { handler.receive(try! JSONSerialization.data(withJSONObject: o)) }
    private func net(_ id: String, method: String = "GET", body: [String: Any]? = nil) {
        var f: [String: Any] = ["v": 1, "t": "net.request", "id": id, "callId": "c1", "method": method, "url": "https://example.invalid/", "timeoutMs": 1000]
        if let body { f["body"] = body }
        feed(f)
    }

    func testAbortReachesTheHookAndTheLateReplyIsDropped() {
        net("n1")
        feed(["v": 1, "t": "net.abort", "id": "a1", "target": "n1"])
        XCTAssertEqual(aborted, ["n1"])
        sent = []
        replies["n1"]?(.response(status: 200, headers: [], finalUrl: "https://example.invalid/", bodyFile: nil, bytes: 0))
        XCTAssertTrue(sent.isEmpty, "the jar gave up on this request; nothing is sent for it")
    }

    func testAbortOfAnUnknownOrFinishedRequestDoesNothing() {
        feed(["v": 1, "t": "net.abort", "id": "a1", "target": "ghost"])
        net("n2")
        replies["n2"]?(.failure(code: "timeout", message: "x"))
        feed(["v": 1, "t": "net.abort", "id": "a2", "target": "n2"])
        XCTAssertTrue(aborted.isEmpty)
    }

    func testInFlightRequestsAreAbortedWhenTheConnectionDrops() {
        net("n3"); net("n4")
        handler.connectionClosed()
        XCTAssertEqual(Set(aborted), ["n3", "n4"])
    }

    func testDuplicateInFlightIdIsRefused() {
        net("n5"); net("n5")
        XCTAssertEqual(requests.count, 1)
        XCTAssertEqual(sent.last?["t"] as? String, "net.err")
        XCTAssertEqual(sent.last?["code"] as? String, "internal")
    }

    func testRequestBodiesOverTheLimitsAreRefused() {
        XCTAssertEqual(HostFrameHandler.maxInlineBodyBytes, 64 * 1024)
        XCTAssertEqual(HostFrameHandler.maxRequestBodyBytes, 2 * 1024 * 1024)
        net("n6", method: "POST", body: ["file": "b.bin", "bytes": 2 * 1024 * 1024 + 1])
        net("n7", method: "POST", body: ["b64": String(repeating: "A", count: 100_000)])
        XCTAssertTrue(requests.isEmpty)
        XCTAssertEqual(sent.map { $0["code"] as? String }, ["too_large", "too_large"])
        net("n8", method: "POST", body: ["file": "b.bin", "bytes": 2 * 1024 * 1024])
        net("n9", method: "POST", body: ["b64": "AAAA"])
        XCTAssertEqual(requests.map(\.id), ["n8", "n9"])
        XCTAssertEqual(requests[0].bodyBytes, 2 * 1024 * 1024)
    }

    func testInlineResponseBodyIsSentAsBase64AndHeadersAreStillFiltered() throws {
        net("n10")
        replies["n10"]?(.inline(status: 200, headers: [["Content-Type", "text/plain"], ["Content-Length", "2"]], finalUrl: "https://example.invalid/", bodyBase64: "aGk="))
        let f = try XCTUnwrap(sent.first)
        XCTAssertEqual(f["t"] as? String, "net.response")
        XCTAssertEqual((f["body"] as? [String: Any])?["b64"] as? String, "aGk=")
        XCTAssertEqual((f["headers"] as? [[String]])?.map { $0[0] }, ["Content-Type"])
    }

    func testReplyAfterTheConnectionClosedIsDropped() {
        net("n11")
        handler.connectionClosed()
        sent = []
        replies["n11"]?(.failure(code: "network", message: "x"))
        XCTAssertTrue(sent.isEmpty)
    }
}

final class JvmIoFolderTests: XCTestCase {
    var root: URL!
    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("jvm-io-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: root) }

    func testReadsAPlainNamedFile() throws {
        try Data("hello".utf8).write(to: root.appendingPathComponent("a.bin"))
        XCTAssertEqual(try JvmIoFolder.read(name: "a.bin", root: root, maxBytes: 100), Data("hello".utf8))
    }
    func testRefusesUnsafeNamesMissingAndOversizedFiles() throws {
        try Data(count: 10).write(to: root.appendingPathComponent("big.bin"))
        XCTAssertThrowsError(try JvmIoFolder.read(name: "../x", root: root, maxBytes: 100)) { XCTAssertEqual($0 as? JvmIoError, .unsafeName) }
        XCTAssertThrowsError(try JvmIoFolder.read(name: "nope.bin", root: root, maxBytes: 100)) { XCTAssertEqual($0 as? JvmIoError, .notFound) }
        XCTAssertThrowsError(try JvmIoFolder.read(name: "big.bin", root: root, maxBytes: 5)) { XCTAssertEqual($0 as? JvmIoError, .tooLarge) }
    }
    func testMoveTakesAFileOutOfTheFolderAndCreatesTheDestinationFolders() throws {
        try Data("img".utf8).write(to: root.appendingPathComponent("p.bin"))
        let dest = FileManager.default.temporaryDirectory.appendingPathComponent("move-\(UUID().uuidString)/jvm-img/one")
        defer { try? FileManager.default.removeItem(at: dest.deletingLastPathComponent().deletingLastPathComponent()) }
        try JvmIoFolder.move(name: "p.bin", root: root, to: dest)
        XCTAssertEqual(try Data(contentsOf: dest), Data("img".utf8))
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("p.bin").path))
    }
    func testMoveRefusesUnsafeNamesMissingFilesAndAnExistingDestination() throws {
        let dest = root.deletingLastPathComponent().appendingPathComponent("moved-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dest) }
        XCTAssertThrowsError(try JvmIoFolder.move(name: "../x", root: root, to: dest)) { XCTAssertEqual($0 as? JvmIoError, .unsafeName) }
        XCTAssertThrowsError(try JvmIoFolder.move(name: "nope.bin", root: root, to: dest)) { XCTAssertEqual($0 as? JvmIoError, .notFound) }
        try Data("a".utf8).write(to: root.appendingPathComponent("a.bin"))
        try Data("old".utf8).write(to: dest)
        XCTAssertThrowsError(try JvmIoFolder.move(name: "a.bin", root: root, to: dest)) { XCTAssertEqual($0 as? JvmIoError, .writeFailed) }
        XCTAssertEqual(try Data(contentsOf: dest), Data("old".utf8))
    }
    func testASymlinkThatLeavesTheFolderIsRefused() throws {
        let outside = FileManager.default.temporaryDirectory.appendingPathComponent("outside-\(UUID().uuidString)")
        try Data("secret".utf8).write(to: outside)
        defer { try? FileManager.default.removeItem(at: outside) }
        try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("link.bin"), withDestinationURL: outside)
        XCTAssertThrowsError(try JvmIoFolder.read(name: "link.bin", root: root, maxBytes: 100)) { XCTAssertEqual($0 as? JvmIoError, .unsafeName) }
    }
    func testWriteCreatesAFreshSafeNameAndTheContentRoundTrips() throws {
        let a = try JvmIoFolder.write(Data("x".utf8), root: root)
        let b = try JvmIoFolder.write(Data("y".utf8), root: root)
        XCTAssertNotEqual(a, b)
        XCTAssertTrue(FrameEnvelope.isSafeFileName(a))
        XCTAssertEqual(try JvmIoFolder.read(name: a, root: root, maxBytes: 10), Data("x".utf8))
    }
    func testReapRemovesLeftovers() throws {
        _ = try JvmIoFolder.write(Data("x".utf8), root: root)
        JvmIoFolder.reap(root: root)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: root.path), [])
    }
}
