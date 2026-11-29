import XCTest
@testable import JvmCore

final class ApkFramesTests: XCTestCase {
    var sent: [[String: Any]] = []
    var handler: HostFrameHandler!
    let sha = String(repeating: "ab", count: 32)

    override func setUp() {
        sent = []
        handler = HostFrameHandler(send: { [unowned self] d in sent.append(try! JSONSerialization.jsonObject(with: d) as! [String: Any]) }, close: { _ in }, net: { _, _ in })
        handler.start()
        handler.receive(try! JSONSerialization.data(withJSONObject: ["v": 1, "t": "ready", "id": "r"]))
        sent = []
    }

    private func feed(_ o: [String: Any]) { handler.receive(try! JSONSerialization.data(withJSONObject: o)) }

    func testLoadSendsAnApkLoadFrameAndCompletesOnTheResult() throws {
        var result: Result<Data, RpcError>?
        handler.loadApk(pkg: "com.example.ext", file: "a1.apk", sha256: sha) { result = $0 }
        let f = try XCTUnwrap(sent.first)
        XCTAssertEqual(f["t"] as? String, "apk.load")
        XCTAssertEqual(f["pkg"] as? String, "com.example.ext")
        XCTAssertEqual(f["file"] as? String, "a1.apk")
        XCTAssertEqual(f["sha256"] as? String, sha)
        feed(["v": 1, "t": "rpc.result", "id": try XCTUnwrap(f["id"] as? String), "ok": true, "value": ["versionCode": 3, "sources": []]])
        guard case .success(let data)? = result else { return XCTFail() }
        XCTAssertEqual((try JSONSerialization.jsonObject(with: data) as? [String: Any])?["versionCode"] as? Int, 3)
    }

    func testLoadFailureKeepsTheJarsCode() throws {
        var result: Result<Data, RpcError>?
        handler.loadApk(pkg: "p.q", file: "a.apk", sha256: sha) { result = $0 }
        feed(["v": 1, "t": "rpc.result", "id": try XCTUnwrap(sent.first?["id"] as? String), "ok": false, "error": ["code": "bad_request", "message": "sha256 does not match the file"]])
        if case .failure(let e)? = result { XCTAssertEqual(e.code, "bad_request") } else { XCTFail() }
    }

    func testBadArgumentsNeverReachTheJar() {
        var codes: [String] = []
        let record: (Result<Data, RpcError>) -> Void = { if case .failure(let e) = $0 { codes.append(e.code) } }
        handler.loadApk(pkg: "bad pkg", file: "a.apk", sha256: sha, completion: record)
        handler.loadApk(pkg: "p.q", file: "../a.apk", sha256: sha, completion: record)
        handler.loadApk(pkg: "p.q", file: "a.apk", sha256: "xyz", completion: record)
        handler.loadApk(pkg: String(repeating: "a", count: 129), file: "a.apk", sha256: sha, completion: record)
        handler.unloadApk(pkg: "../x", completion: record)
        XCTAssertTrue(sent.isEmpty)
        XCTAssertEqual(codes, Array(repeating: "bad_request", count: 5))
    }

    func testUnloadSendsAnApkUnloadFrame() throws {
        var ok = false
        handler.unloadApk(pkg: "com.example.ext") { if case .success = $0 { ok = true } }
        let f = try XCTUnwrap(sent.first)
        XCTAssertEqual(f["t"] as? String, "apk.unload")
        XCTAssertEqual(f["pkg"] as? String, "com.example.ext")
        feed(["v": 1, "t": "rpc.result", "id": try XCTUnwrap(f["id"] as? String), "ok": true, "value": [:]])
        XCTAssertTrue(ok)
    }

    func testNothingIsSentBeforeReadyAndAConnectionDropFailsThePending() {
        let fresh = HostFrameHandler(send: { [unowned self] d in sent.append(try! JSONSerialization.jsonObject(with: d) as! [String: Any]) }, close: { _ in }, net: { _, _ in })
        sent = []
        var code: String?
        fresh.loadApk(pkg: "p.q", file: "a.apk", sha256: sha) { if case .failure(let e) = $0 { code = e.code } }
        XCTAssertTrue(sent.isEmpty)
        XCTAssertEqual(code, "internal")

        var dropped: String?
        handler.loadApk(pkg: "p.q", file: "a.apk", sha256: sha) { if case .failure(let e) = $0 { dropped = e.code } }
        handler.connectionClosed()
        XCTAssertEqual(dropped, "internal")
    }
}

final class JvmIoCopyInTests: XCTestCase {
    var root: URL!; var src: URL!
    override func setUpWithError() throws {
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("copyin-\(UUID().uuidString)")
        root = base.appendingPathComponent("io"); src = base.appendingPathComponent("src")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: src, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: root.deletingLastPathComponent()) }

    func testCopiesUnderAFreshSafeNameAndKeepsTheOriginal() throws {
        let file = src.appendingPathComponent("x.apk")
        try Data("apk".utf8).write(to: file)
        let a = try JvmIoFolder.copyIn(from: file, root: root, maxBytes: 100)
        let b = try JvmIoFolder.copyIn(from: file, root: root, maxBytes: 100)
        XCTAssertNotEqual(a, b)
        XCTAssertTrue(FrameEnvelope.isSafeFileName(a))
        XCTAssertEqual(try JvmIoFolder.read(name: a, root: root, maxBytes: 100), Data("apk".utf8))
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path))
    }
    func testRefusesMissingAndOversizedSources() throws {
        XCTAssertThrowsError(try JvmIoFolder.copyIn(from: src.appendingPathComponent("no.apk"), root: root, maxBytes: 100)) { XCTAssertEqual($0 as? JvmIoError, .notFound) }
        let big = src.appendingPathComponent("big.apk")
        try Data(count: 50).write(to: big)
        XCTAssertThrowsError(try JvmIoFolder.copyIn(from: big, root: root, maxBytes: 10)) { XCTAssertEqual($0 as? JvmIoError, .tooLarge) }
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: root.path), [], "nothing is left behind on failure")
    }
    func testRemoveDeletesOnlyThatNamedFile() throws {
        let a = try JvmIoFolder.write(Data("1".utf8), root: root), b = try JvmIoFolder.write(Data("2".utf8), root: root)
        JvmIoFolder.remove(name: a, root: root)
        JvmIoFolder.remove(name: "../escape", root: root)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: root.path), [b])
    }
}

final class ApkInspectFrameTests: XCTestCase {
    func testInspectSendsAnApkInspectFrameWithTheFileOnly() throws {
        var sent: [[String: Any]] = []
        let h = HostFrameHandler(send: { sent.append(try! JSONSerialization.jsonObject(with: $0) as! [String: Any]) }, close: { _ in }, net: { _, _ in })
        h.start(); h.receive(try JSONSerialization.data(withJSONObject: ["v": 1, "t": "ready", "id": "r"])); sent = []
        var result: Result<Data, RpcError>?
        h.inspectApk(file: "a1.apk") { result = $0 }
        let f = try XCTUnwrap(sent.first)
        XCTAssertEqual(f["t"] as? String, "apk.inspect")
        XCTAssertEqual(f["file"] as? String, "a1.apk")
        XCTAssertNil(f["pkg"]); XCTAssertNil(f["sha256"])
        h.receive(try JSONSerialization.data(withJSONObject: ["v": 1, "t": "rpc.result", "id": try XCTUnwrap(f["id"] as? String), "ok": true, "value": ["pkg": "p.q"]]))
        guard case .success? = result else { return XCTFail() }
        var bad: String?
        h.inspectApk(file: "../x") { if case .failure(let e) = $0 { bad = e.code } }
        XCTAssertEqual(bad, "bad_request")
    }
}
