import XCTest
@testable import JvmCore

/// The console is the only window into the jar on a phone, so every frame in both directions leaves one line with its type,
/// id, outcome and elapsed time, and never a url, header, body, path or file name.
final class HostFrameLogTests: XCTestCase {
    var lines: [String] = []
    var sent: [[String: Any]] = []
    var clock = 1000.0
    var handler: HostFrameHandler!
    let sha = String(repeating: "ab", count: 32)

    override func setUp() {
        lines = []; sent = []; clock = 1000.0
        handler = HostFrameHandler(
            send: { [unowned self] d in sent.append(try! JSONSerialization.jsonObject(with: d) as! [String: Any]) },
            close: { _ in },
            net: { _, _ in },
            log: { [unowned self] in lines.append($0) },
            now: { [unowned self] in clock })
    }

    private func feed(_ o: [String: Any]) { handler.receive(try! JSONSerialization.data(withJSONObject: o)) }
    private func ready() { handler.start(); clock += 0.4; feed(["v": 1, "t": "ready", "id": "hello", "server": "9", "libs": [16], "maxCalls": 4]); lines = []; sent = [] }

    func testHelloAndReadyAreLoggedWithTheTimeBetweenThem() {
        handler.start()
        clock += 0.42
        feed(["v": 1, "t": "ready", "id": "hello", "server": "9"])
        XCTAssertEqual(lines.count, 2)
        XCTAssertTrue(lines[0].hasPrefix("[JvmServer] -> hello id=hello"), lines[0])
        XCTAssertEqual(lines[1], "[JvmServer] <- ready id=hello ok=- code=- ms=420")
    }

    func testAnApkLoadIsLoggedOutAndBackWithItsOutcomeAndElapsedTime() throws {
        ready()
        handler.loadApk(pkg: "com.example.ext", file: "r1.apk", sha256: sha) { _ in }
        let id = try XCTUnwrap(sent.first?["id"] as? String)
        XCTAssertTrue(lines[0].hasPrefix("[JvmServer] -> apk.load id=\(id)"), lines[0])
        clock += 7.5
        feed(["v": 1, "t": "rpc.result", "id": id, "ok": true, "value": ["versionCode": 3]])
        XCTAssertEqual(lines[1], "[JvmServer] <- rpc.result id=\(id) ok=true code=- ms=7500")
    }

    func testAFailureLogsTheJarCode() throws {
        ready()
        handler.loadApk(pkg: "p.q", file: "r1.apk", sha256: sha) { _ in }
        let id = try XCTUnwrap(sent.first?["id"] as? String)
        clock += 120
        feed(["v": 1, "t": "rpc.result", "id": id, "ok": false, "error": ["code": "timeout", "message": "the call timed out"]])
        XCTAssertEqual(lines[1], "[JvmServer] <- rpc.result id=\(id) ok=false code=timeout ms=120000")
    }

    func testTheLoadFrameCarriesExactlyTheDocumentedFields() throws {
        ready()
        handler.loadApk(pkg: "com.example.ext", file: "r1.apk", sha256: sha) { _ in }
        let f = try XCTUnwrap(sent.first)
        XCTAssertEqual(Set(f.keys), ["v", "t", "id", "pkg", "file", "sha256", "timeoutMs"])
        XCTAssertEqual(f["v"] as? Int, 1)
    }

    func testSlowAnswersOutOfOrderGoToTheRightCallersWithTheirOwnTimes() throws {
        ready()
        var a: Result<Data, RpcError>?, b: Result<Data, RpcError>?
        handler.loadApk(pkg: "pkg.a", file: "a.apk", sha256: sha) { a = $0 }
        let ida = try XCTUnwrap(sent.last?["id"] as? String)
        clock += 1
        handler.loadApk(pkg: "pkg.b", file: "b.apk", sha256: sha) { b = $0 }
        let idb = try XCTUnwrap(sent.last?["id"] as? String)
        XCTAssertNotEqual(ida, idb)
        clock += 8 // b answers first, after 8 s; a is still loading
        feed(["v": 1, "t": "rpc.result", "id": idb, "ok": true, "value": ["pkg": "pkg.b"]])
        XCTAssertNil(a)
        guard case .success(let db)? = b else { return XCTFail("b not completed") }
        XCTAssertEqual((try JSONSerialization.jsonObject(with: db) as? [String: Any])?["pkg"] as? String, "pkg.b")
        clock += 20
        feed(["v": 1, "t": "rpc.result", "id": ida, "ok": true, "value": ["pkg": "pkg.a"]])
        guard case .success(let da)? = a else { return XCTFail("a not completed") }
        XCTAssertEqual((try JSONSerialization.jsonObject(with: da) as? [String: Any])?["pkg"] as? String, "pkg.a")
        XCTAssertTrue(lines.contains("[JvmServer] <- rpc.result id=\(idb) ok=true code=- ms=8000"), lines.joined(separator: "\n"))
        XCTAssertTrue(lines.contains("[JvmServer] <- rpc.result id=\(ida) ok=true code=- ms=29000"), lines.joined(separator: "\n"))
    }

    func testAResultForAnIdNobodyWaitsForIsLoggedAndIgnored() {
        ready()
        feed(["v": 1, "t": "rpc.result", "id": "c99", "ok": true, "value": 1])
        XCTAssertEqual(lines, ["[JvmServer] <- rpc.result id=c99 ok=true code=- ms=-"])
    }

    func testNetFramesAreLoggedWithoutUrlsHeadersBodiesOrFileNames() throws {
        ready()
        feed(["v": 1, "t": "net.request", "id": "n1", "callId": "c1", "method": "GET", "url": "https://secret-host.example.invalid/private/path?q=1",
              "headers": [["Authorization", "Bearer s3cr3t"]], "body": ["file": "r123secretname.bin"], "timeoutMs": 1000])
        handler.receive(Data()) // an empty frame is refused quietly
        let all = lines.joined(separator: "\n")
        XCTAssertTrue(all.contains("<- net.request id=n1"), all)
        for leak in ["secret-host", "private/path", "s3cr3t", "Authorization", "r123secretname", "https://"] { XCTAssertFalse(all.contains(leak), leak) }
    }

    func testEveryLoggedLineHasTheShapeAndNoLineIsLong() throws {
        ready()
        handler.loadApk(pkg: "p.q", file: "r.apk", sha256: sha) { _ in }
        feed(["v": 1, "t": "ping", "id": "p1"])
        feed(["v": 1, "t": "status", "id": "s1", "heap": 1])
        for l in lines {
            XCTAssertTrue(l.hasPrefix("[JvmServer] -> ") || l.hasPrefix("[JvmServer] <- "), l)
            XCTAssertLessThan(l.count, 140, l)
        }
    }

    func testNoLoggerIsFine() {
        let h = HostFrameHandler(send: { _ in }, close: { _ in }, net: { _, _ in })
        h.start()
    }
}
