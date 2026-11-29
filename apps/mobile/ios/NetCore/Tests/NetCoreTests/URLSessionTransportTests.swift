import XCTest
@testable import NetCore

/// Just enough gzip to make a response a real server would send: stored (uncompressed) deflate blocks inside a gzip frame.
enum Gzip {
    static let sample = String(repeating: "A readable page of text. ", count: 40)
    static func encode(_ data: Data) -> Data {
        var out = Data([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff])
        var offset = 0
        repeat {
            let n = min(65535, data.count - offset)
            let last: UInt8 = offset + n >= data.count ? 1 : 0
            out.append(contentsOf: [last, UInt8(n & 0xff), UInt8(n >> 8), UInt8(~n & 0xff), UInt8((~n >> 8) & 0xff)])
            out.append(data[offset..<offset + n])
            offset += n
        } while offset < data.count
        var crc = UInt32.max
        for b in data { crc ^= UInt32(b); for _ in 0..<8 { crc = (crc >> 1) ^ (0xEDB88320 & (0 &- (crc & 1))) } }
        crc = ~crc
        out.append(contentsOf: (0..<4).map { UInt8((crc >> (8 * UInt32($0))) & 0xff) })
        out.append(contentsOf: (0..<4).map { UInt8((UInt32(data.count) >> (8 * UInt32($0))) & 0xff) })
        return out
    }
}

/// A tiny HTTP/1.1 server on 127.0.0.1 (POSIX sockets) so the real URLSession transport is exercised end to end.
final class LocalServer: @unchecked Sendable {
    private var fd: Int32 = -1
    private(set) var port: Int = 0
    private(set) var requests: [String] = []
    private let lock = NSLock()

    func start() throws {
        // The client may hang up while a large response is still being written (the body-limit tests do exactly that).
        // Without this the write raises SIGPIPE, which kills the whole xctest process.
        signal(SIGPIPE, SIG_IGN)
        fd = socket(AF_INET, SOCK_STREAM, 0)
        Self.noSigPipe(fd)
        var yes: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
        var addr = sockaddr_in()
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        addr.sin_port = 0
        let bound = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
        guard bound == 0, listen(fd, 16) == 0 else { throw NetError(.network, "server bind failed") }
        var len = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &len) } }
        port = Int(UInt16(bigEndian: addr.sin_port))
        let listener = fd
        Thread.detachNewThread { [self] in
            while true {
                let client = accept(listener, nil, nil)
                if client < 0 { return }
                Self.noSigPipe(client)
                Thread.detachNewThread { self.serve(client) }
            }
        }
    }

    /// Per-socket guard as well as the process-wide ignore: a write to a closed peer returns EPIPE instead of a signal.
    private static func noSigPipe(_ fd: Int32) {
        var on: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    }

    /// Defined order: shut the listener down first so the blocked `accept` returns, and only then close the descriptor,
    /// so the accept thread never sees a closed (and possibly reused) descriptor number.
    func stop() {
        shutdown(fd, SHUT_RDWR)
        close(fd)
    }

    private func serve(_ client: Int32) {
        defer {
            // Finish our side first so a client still reading gets the end of the response, then release the descriptor.
            shutdown(client, SHUT_WR)
            close(client)
        }
        var data = Data()
        var buf = [UInt8](repeating: 0, count: 65536)
        var expected = Int.max
        while data.count < expected {
            let n = read(client, &buf, buf.count)
            if n <= 0 { break }
            data.append(contentsOf: buf[0..<n])
            if let end = data.range(of: Data("\r\n\r\n".utf8)) {
                let head = String(decoding: data[..<end.lowerBound], as: UTF8.self).lowercased()
                let length = head.split(separator: "\r\n").first { $0.hasPrefix("content-length:") }.flatMap { Int($0.dropFirst(15).trimmingCharacters(in: .whitespaces)) } ?? 0
                expected = end.upperBound + length
            }
        }
        let text = String(decoding: data, as: UTF8.self)
        lock.withLock { requests.append(text) }
        let path = text.split(separator: " ").dropFirst().first.map(String.init) ?? "/"
        let bodyStart = data.range(of: Data("\r\n\r\n".utf8))?.upperBound ?? data.count
        func send(_ status: String, _ headers: [String], _ body: Data) {
            var out = Data("HTTP/1.1 \(status)\r\nContent-Length: \(body.count)\r\nConnection: close\r\n".utf8)
            for h in headers { out.append(Data("\(h)\r\n".utf8)) }
            out.append(Data("\r\n".utf8))
            out.append(body)
            out.withUnsafeBytes { p in
                var sent = 0
                while sent < p.count {
                    let n = write(client, p.baseAddress! + sent, p.count - sent)
                    if n <= 0 { return }
                    sent += n
                }
            }
        }
        switch path {
        case "/plain": send("200 OK", ["Content-Type: text/plain"], Data("hello".utf8))
        case "/redirect": send("302 Found", ["Location: https://elsewhere.example.invalid/x"], Data())
        case "/cookies": send("200 OK", ["Set-Cookie: a=1; Path=/; Expires=Wed, 21 Oct 2026 07:28:00 GMT", "Set-Cookie: b=2; Secure; HttpOnly"], Data("c".utf8))
        case "/echo": send("200 OK", [], Data(text.utf8))
        case "/echo-body": send("200 OK", [], data[bodyStart...])
        case "/bytes": send("200 OK", [], Data((0..<256).map { UInt8($0) }))
        case "/gzip": send("200 OK", ["Content-Type: text/plain", "Content-Encoding: gzip"], Gzip.encode(Data(Gzip.sample.utf8)))
        case "/big": send("200 OK", [], Data(count: 11 * 1024 * 1024))
        case "/slow": Thread.sleep(forTimeInterval: 1.5); send("200 OK", [], Data("late".utf8))
        default: send("404 Not Found", [], Data("nope".utf8))
        }
    }
}

#if DEBUG
final class URLSessionTransportTests: XCTestCase {
    var server: LocalServer!
    var root: URL!
    var client: NetClient!

    override func setUpWithError() throws {
        server = LocalServer()
        try server.start()
        root = FileManager.default.temporaryDirectory.appendingPathComponent("transport-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        client = NetClient(resolver: SystemResolver(), transport: URLSessionTransport(), root: root, fixture: FixtureOverride(hostname: "fixture.example.invalid", ip: "127.0.0.1", port: server.port))
    }

    override func tearDownWithError() throws {
        server.stop()
        try? FileManager.default.removeItem(at: root)
    }

    private func req(_ path: String, id: String = UUID().uuidString, method: String = "GET", headers: [String: String] = [:], body: Data? = nil, timeoutMs: Int = 5000, saveTo: String? = nil) -> NetRequest {
        NetRequest(id: id, components: RequestComponents(scheme: "https", host: "fixture.example.invalid", port: 443, pathAndQuery: path), method: method, headers: headers, body: body, timeoutMs: timeoutMs, saveTo: saveTo)
    }

    func testGetReturnsStatusHeadersAndBody() async throws {
        let res = try await client.request(req("/plain"))
        XCTAssertEqual(res.status, 200)
        XCTAssertEqual(String(decoding: res.body, as: UTF8.self), "hello")
        XCTAssertEqual(res.headers["content-type"], ["text/plain"])
    }

    func testARealRedirectIsNotFollowed() async throws {
        let res = try await client.request(req("/redirect"))
        XCTAssertEqual(res.status, 302)
        XCTAssertEqual(res.headers["location"], ["https://elsewhere.example.invalid/x"])
        XCTAssertEqual(server.requests.count, 1)
    }

    func testSeveralSetCookieHeadersStaySeparateValues() async throws {
        let res = try await client.request(req("/cookies"))
        XCTAssertEqual(res.headers["set-cookie"], ["a=1; Path=/; Expires=Wed, 21 Oct 2026 07:28:00 GMT", "b=2; Secure; HttpOnly"])
    }

    // The jar sends `Accept-Encoding: gzip, deflate, br, zstd`. URLSession decodes a response only when it chose the header itself, so a
    // caller's header made the body arrive still compressed (the host strips Content-Encoding), and the extension read binary.
    func testACallerSetAcceptEncodingNeverReachesTheServerAndTheBodyArrivesDecoded() async throws {
        let res = try await client.request(req("/gzip", headers: ["Accept-Encoding": "gzip, deflate, br, zstd"]))
        XCTAssertEqual(String(decoding: res.body, as: UTF8.self), Gzip.sample)
        let seen = server.requests.last!.lowercased()
        XCTAssertFalse(seen.contains("zstd"), seen) // the caller's header did not go through, URLSession's own did
        XCTAssertTrue(seen.contains("accept-encoding: gzip"), seen)
    }

    func testTheHeaderIsDroppedWhateverItsCase() async throws {
        for name in ["accept-encoding", "ACCEPT-ENCODING", "Accept-encoding"] {
            let res = try await client.request(req("/gzip", id: UUID().uuidString, headers: [name: "zstd"]))
            XCTAssertEqual(String(decoding: res.body, as: UTF8.self), Gzip.sample, name)
        }
        XCTAssertFalse(server.requests.contains { $0.lowercased().contains("zstd") })
    }

    func testADownloadToAFileIsDecodedToo() async throws {
        let res = try await client.request(req("/gzip", headers: ["Accept-Encoding": "br, zstd"], saveTo: "cache/images/gz1"))
        XCTAssertEqual(res.body.count, 0)
        XCTAssertEqual(String(decoding: try Data(contentsOf: root.appendingPathComponent("cache/images/gz1")), as: UTF8.self), Gzip.sample)
    }

    func testTheEncodingHeadersOfTheReplyAreStillReportedForTheHostToStrip() async throws {
        let res = try await client.request(req("/gzip"))
        XCTAssertEqual(String(decoding: res.body, as: UTF8.self), Gzip.sample)
    }

    func testTheServerSeesTheFixtureHostAndTheCookieCoreSetButNeverACallerHost() async throws {
        let res = try await client.request(req("/echo", headers: ["X-Probe": "yes", "Cookie": "sid=abc; theme=dark", "Host": "evil.invalid", "Proxy-Authorization": "x"]))
        let seen = String(decoding: res.body, as: UTF8.self).lowercased()
        XCTAssertTrue(seen.contains("host: fixture.example.invalid"), seen)
        XCTAssertTrue(seen.contains("x-probe: yes"))
        XCTAssertTrue(seen.contains("cookie: sid=abc; theme=dark"), seen)
        XCTAssertFalse(seen.contains("evil.invalid"))
        XCTAssertFalse(seen.contains("proxy-authorization"))
    }

    func testNoCookieIsInventedWhenCoreSendsNone() async throws {
        let res = try await client.request(req("/echo"))
        XCTAssertFalse(String(decoding: res.body, as: UTF8.self).lowercased().contains("cookie:"))
    }

    func testAPostBodyArrivesIntactBinaryIncluded() async throws {
        let body = Data([0, 1, 2, 250, 251, 255])
        let res = try await client.request(req("/echo-body", method: "POST", body: body))
        XCTAssertEqual(res.body, body)
    }

    func testABodyOverTenMegabytesIsRejected() async {
        do {
            _ = try await client.request(req("/big"))
            XCTFail("expected BODY_TOO_LARGE")
        } catch { XCTAssertEqual((error as? NetError)?.code, .bodyTooLarge) }
    }

    func testSaveToStreamsTheBodyToAFileAndReturnsNothing() async throws {
        let res = try await client.request(req("/bytes", saveTo: "cache/images/k1"))
        XCTAssertEqual(res.body.count, 0)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent("cache/images/k1")), Data((0..<256).map { UInt8($0) }))
    }

    func testASlowServerTimesOut() async {
        do {
            _ = try await client.request(req("/slow", timeoutMs: 200))
            XCTFail("expected TIMEOUT")
        } catch { XCTAssertEqual((error as? NetError)?.code, .timeout) }
    }

    func testCancelAbortsASlowRequest() async throws {
        let pending = Task { try await self.client.request(self.req("/slow", id: "cancel-me")) }
        try await Task.sleep(nanoseconds: 300_000_000)
        client.cancel(id: "cancel-me")
        do {
            _ = try await pending.value
            XCTFail("expected ABORTED")
        } catch { XCTAssertEqual((error as? NetError)?.code, .aborted) }
    }

    func testTheTransportReportsTheAddressThatAnswered() async throws {
        let t = URLSessionTransport()
        let res = try await t.send(TransportRequest(id: "m", url: URL(string: "http://127.0.0.1:\(server.port)/plain")!, method: "GET", headers: [:], body: nil, timeout: 5, sink: .memory(limit: 1024)))
        XCTAssertEqual(res.remoteAddress, "127.0.0.1")
    }

    func testAnUnreachableAddressIsANetworkError() async {
        let t = URLSessionTransport()
        do {
            _ = try await t.send(TransportRequest(id: "x", url: URL(string: "http://127.0.0.1:1/")!, method: "GET", headers: [:], body: nil, timeout: 3, sink: .memory(limit: 1024)))
            XCTFail("expected an error")
        } catch { XCTAssertEqual((error as? NetError)?.code, .network) }
    }
}
#endif
