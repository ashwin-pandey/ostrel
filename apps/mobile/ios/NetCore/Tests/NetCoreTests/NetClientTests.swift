import XCTest
@testable import NetCore

/// A resolver that answers from a table and records what it was asked.
final class StubResolver: HostResolver, @unchecked Sendable {
    var table: [String: [String]]
    private(set) var asked: [String] = []
    init(_ table: [String: [String]]) { self.table = table }
    func resolve(_ host: String) async throws -> [String] {
        asked.append(host)
        return table[host] ?? []
    }
}

/// A transport that returns a scripted response (or hangs until cancelled) and records every request.
final class StubTransport: Transport, @unchecked Sendable {
    var reply: @Sendable (TransportRequest) async throws -> TransportResponse
    private let lock = NSLock()
    private(set) var sent: [TransportRequest] = []
    private(set) var cancelled: [String] = []
    init(_ reply: @escaping @Sendable (TransportRequest) async throws -> TransportResponse) { self.reply = reply }

    func send(_ request: TransportRequest) async throws -> TransportResponse {
        lock.withLock { sent.append(request) }
        return try await reply(request)
    }

    func cancel(id: String) { lock.withLock { cancelled.append(id) } }
}

let publicIP = "93.184.216.34"
let ok: @Sendable (TransportRequest) async throws -> TransportResponse = { _ in TransportResponse(status: 200, headers: ["content-type": ["text/plain"]], body: Data("hi".utf8), remoteAddress: "93.184.216.34") }
let hang: @Sendable (TransportRequest) async throws -> TransportResponse = { _ in
    try await Task.sleep(nanoseconds: 30_000_000_000)
    throw NetError(.network, "never")
}

final class NetClientTests: XCTestCase {
    var root: URL!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("netclient-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: root) }

    private func request(_ path: String = "/x", host: String = "repo.example.invalid", id: String = "1", method: String = "GET", headers: [String: String] = [:], timeoutMs: Int = 5000, saveTo: String? = nil, body: Data? = nil) -> NetRequest {
        NetRequest(id: id, components: RequestComponents(scheme: "https", host: host, port: 443, pathAndQuery: path), method: method, headers: headers, body: body, timeoutMs: timeoutMs, saveTo: saveTo)
    }

    private func client(_ transport: StubTransport, resolver: StubResolver? = nil) -> NetClient {
        NetClient(resolver: resolver ?? StubResolver(["repo.example.invalid": [publicIP]]), transport: transport, root: root)
    }

    private func code(_ block: () async throws -> Void, file: StaticString = #filePath, line: UInt = #line) async -> NetErrorCode? {
        do {
            try await block()
            XCTFail("expected a NetError", file: file, line: line)
            return nil
        } catch { return (error as? NetError)?.code }
    }

    func testAGoodRequestIsSentToTheRebuiltHttpsUrlAndReturned() async throws {
        let t = StubTransport(ok)
        let res = try await client(t).request(request("/a/b?q=1"))
        XCTAssertEqual(res.status, 200)
        XCTAssertEqual(String(decoding: res.body, as: UTF8.self), "hi")
        XCTAssertEqual(t.sent.first?.url.absoluteString, "https://repo.example.invalid/a/b?q=1")
    }

    func testARedirectResponseIsReturnedNotFollowed() async throws {
        let t = StubTransport { _ in TransportResponse(status: 302, headers: ["location": ["https://elsewhere.example.invalid/x"]], body: Data(), remoteAddress: publicIP) }
        let res = try await client(t).request(request())
        XCTAssertEqual(res.status, 302)
        XCTAssertEqual(res.headers["location"], ["https://elsewhere.example.invalid/x"])
        XCTAssertEqual(t.sent.count, 1)
    }

    func testAHostResolvingToAPrivateAddressIsRejectedBeforeAnyRequestIsSent() async {
        for ip in ["127.0.0.1", "10.0.0.1", "169.254.169.254", "::1", "::ffff:10.0.0.1", "64:ff9b::a00:1"] {
            let t = StubTransport(ok)
            let c = client(t, resolver: StubResolver(["repo.example.invalid": [ip]]))
            let got = await code { _ = try await c.request(self.request()) }
            XCTAssertEqual(got, .blockedAddress, ip)
            XCTAssertEqual(t.sent.count, 0, "nothing may be sent for \(ip)")
        }
    }

    func testOnePrivateAddressAmongPublicOnesBlocksTheHost() async {
        let t = StubTransport(ok)
        let c = client(t, resolver: StubResolver(["repo.example.invalid": [publicIP, "192.168.0.5"]]))
        let got = await code { _ = try await c.request(self.request()) }
        XCTAssertEqual(got, .blockedAddress)
        XCTAssertEqual(t.sent.count, 0)
    }

    func testAHostThatDoesNotResolveIsANetworkError() async {
        let t = StubTransport(ok)
        let c = client(t, resolver: StubResolver([:]))
        let got = await code { _ = try await c.request(self.request()) }
        XCTAssertEqual(got, .network)
        XCTAssertEqual(t.sent.count, 0)
    }

    func testAResponseWhoseRemoteAddressIsPrivateIsDiscarded() async {
        let t = StubTransport { _ in TransportResponse(status: 200, headers: [:], body: Data("secret".utf8), remoteAddress: "10.1.2.3") }
        let got = await code { _ = try await self.client(t).request(self.request()) }
        XCTAssertEqual(got, .blockedAddress)
    }

    func testAResponseWithNoRemoteAddressIsRejected() async {
        let t = StubTransport { _ in TransportResponse(status: 200, headers: [:], body: Data("x".utf8), remoteAddress: nil) }
        let got = await code { _ = try await self.client(t).request(self.request()) }
        XCTAssertEqual(got, .blockedAddress)
    }

    func testAMemoryBodyOverTenMegabytesIsRejected() async {
        let big = Data(count: RequestPolicy.maxMemoryBodyBytes + 1)
        let t = StubTransport { _ in TransportResponse(status: 200, headers: [:], body: big, remoteAddress: publicIP) }
        let got = await code { _ = try await self.client(t).request(self.request()) }
        XCTAssertEqual(got, .bodyTooLarge)
        guard case .memory(let limit) = t.sent.first?.sink else { return XCTFail("memory sink expected") }
        XCTAssertEqual(limit, 10 * 1024 * 1024)
    }

    func testSaveToWritesTheFileAndReturnsAnEmptyBody() async throws {
        let t = StubTransport { r in
            guard case .file(let url, _) = r.sink else { throw NetError(.network, "file sink expected") }
            try Data("page-bytes".utf8).write(to: url)
            return TransportResponse(status: 200, headers: [:], body: Data(), remoteAddress: publicIP)
        }
        let res = try await client(t).request(request(saveTo: "cache/images/ab12"))
        XCTAssertEqual(res.body.count, 0)
        let target = root.appendingPathComponent("cache/images/ab12")
        XCTAssertEqual(try String(contentsOf: target, encoding: .utf8), "page-bytes")
        XCTAssertFalse(FileManager.default.fileExists(atPath: target.path + ".part"))
    }

    func testSaveToReplacesAnExistingFile() async throws {
        let target = root.appendingPathComponent("f.bin")
        try Data("old".utf8).write(to: target)
        let t = StubTransport { r in
            guard case .file(let url, _) = r.sink else { throw NetError(.network, "file sink expected") }
            try Data("new".utf8).write(to: url)
            return TransportResponse(status: 200, headers: [:], body: Data(), remoteAddress: publicIP)
        }
        _ = try await client(t).request(request(saveTo: "f.bin"))
        XCTAssertEqual(try String(contentsOf: target, encoding: .utf8), "new")
    }

    func testSaveToOutsideTheRootIsRejectedBeforeAnyRequest() async {
        for bad in ["../x", "/etc/passwd", "a/../../x"] {
            let t = StubTransport(ok)
            let got = await code { _ = try await self.client(t).request(self.request(saveTo: bad)) }
            XCTAssertEqual(got, .pathEscape, bad)
            XCTAssertEqual(t.sent.count, 0)
        }
    }

    func testAPrivateRemoteAddressDeletesTheSavedFile() async throws {
        let t = StubTransport { r in
            guard case .file(let url, _) = r.sink else { throw NetError(.network, "file sink expected") }
            try Data("secret".utf8).write(to: url)
            return TransportResponse(status: 200, headers: [:], body: Data(), remoteAddress: "10.0.0.9")
        }
        let got = await code { _ = try await self.client(t).request(self.request(saveTo: "leak.bin")) }
        XCTAssertEqual(got, .blockedAddress)
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("leak.bin").path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("leak.bin.part").path))
    }

    func testTheCookieSetByCoreIsForwardedWhileHeadersTheAdapterOwnsNeverReachTheTransport() async throws {
        let t = StubTransport(ok)
        _ = try await client(t).request(request(headers: ["Host": "evil.invalid", "Cookie": "sid=abc; theme=dark", "Content-Length": "999", "Transfer-Encoding": "chunked", "Proxy-Authorization": "x", "Referer": "https://repo.example.invalid/"]))
        XCTAssertEqual(t.sent.first?.headers, ["cookie": "sid=abc; theme=dark", "referer": "https://repo.example.invalid/"])
    }

    func testOnlyPostCarriesABody() async throws {
        let t = StubTransport(ok)
        let c = client(t)
        _ = try await c.request(request(id: "a", method: "POST", body: Data([1, 2, 3])))
        _ = try await c.request(request(id: "b", method: "GET", body: Data([1, 2, 3])))
        XCTAssertEqual(t.sent[0].body, Data([1, 2, 3]))
        XCTAssertNil(t.sent[1].body)
    }

    func testPortsAndSchemesOtherThanHttps443AreRejected() async {
        for (scheme, port) in [("https", 8443), ("https", 80), ("http", 443), ("http", 80)] {
            let t = StubTransport(ok)
            var r = request()
            r.components.scheme = scheme
            r.components.port = port
            let got = await code { _ = try await self.client(t).request(r) }
            XCTAssertEqual(got, .badUrl, "\(scheme):\(port)")
            XCTAssertEqual(t.sent.count, 0)
        }
    }

    func testAMethodOutsideGetPostHeadIsRejected() async {
        let got = await code { _ = try await self.client(StubTransport(ok)).request(self.request(method: "DELETE")) }
        XCTAssertEqual(got, .badUrl)
    }

    func testATimeoutCancelsTheTransportAndReportsTimeout() async {
        let t = StubTransport(hang)
        let got = await code { _ = try await self.client(t).request(self.request(timeoutMs: 100)) }
        XCTAssertEqual(got, .timeout)
        XCTAssertTrue(t.cancelled.contains("1"))
    }

    func testCancelAbortsARunningRequest() async throws {
        let t = StubTransport(hang)
        let c = client(t)
        let pending = Task { try await c.request(self.request(id: "slow")) }
        try await Task.sleep(nanoseconds: 100_000_000)
        c.cancel(id: "slow")
        do {
            _ = try await pending.value
            XCTFail("expected ABORTED")
        } catch { XCTAssertEqual((error as? NetError)?.code, .aborted) }
        XCTAssertTrue(t.cancelled.contains("slow"))
    }

    func testACancelThatArrivesBeforeTheRequestStartsStillAbortsIt() async {
        // On the bridge the cancel can be handled before the request has registered itself.
        let t = StubTransport(ok)
        let c = client(t)
        c.cancel(id: "early")
        let got = await code { _ = try await c.request(self.request(id: "early")) }
        XCTAssertEqual(got, .aborted)
        XCTAssertTrue(t.sent.isEmpty)
    }

    func testAnEarlyCancelOnlyAffectsItsOwnId() async throws {
        let c = client(StubTransport(ok))
        c.cancel(id: "early")
        let res = try await c.request(request(id: "other"))
        XCTAssertEqual(res.status, 200)
    }

    func testTheRecordOfEarlyCancelsIsBounded() async throws {
        let c = client(StubTransport(ok))
        for i in 0..<1000 { c.cancel(id: "gone\(i)") }
        let res = try await c.request(request(id: "gone0")) // the oldest were forgotten: this one runs
        XCTAssertEqual(res.status, 200)
        let got = await code { _ = try await c.request(self.request(id: "gone999")) } // the newest is still remembered
        XCTAssertEqual(got, .aborted)
    }

    func testCancellingAnUnknownIdIsHarmless() {
        client(StubTransport(ok)).cancel(id: "nope")
    }

    #if DEBUG
    private func fixtureClient(_ t: StubTransport, resolver: StubResolver = StubResolver([:])) -> NetClient {
        NetClient(resolver: resolver, transport: t, root: root, fixture: FixtureOverride(hostname: "fixture.example.invalid", ip: "192.168.1.5", port: 8080))
    }

    func testFixtureOverrideSendsPlainHttpToTheOverrideAddressForExactlyThatHost() async throws {
        let t = StubTransport { _ in TransportResponse(status: 200, headers: [:], body: Data("fx".utf8), remoteAddress: nil) }
        let res = try await fixtureClient(t).request(request("/echo?x=1", host: "fixture.example.invalid"))
        XCTAssertEqual(res.status, 200)
        XCTAssertEqual(t.sent.first?.url.absoluteString, "http://192.168.1.5:8080/echo?x=1")
        XCTAssertEqual(t.sent.first?.headers["host"], "fixture.example.invalid")
    }

    func testFixtureOverrideDoesNotApplyToAnyOtherHostPortOrScheme() async {
        let t = StubTransport(ok)
        let c = fixtureClient(t, resolver: StubResolver(["repo.example.invalid": ["10.0.0.1"], "other.example.invalid": [publicIP]]))
        // another host still faces the private-address block
        let blocked = await code { _ = try await c.request(self.request(host: "repo.example.invalid")) }
        XCTAssertEqual(blocked, .blockedAddress)
        // a sibling name is not the fixture
        var sibling = request(host: "fixture.example.invalid.other.invalid")
        sibling.components.host = "fixture2.example.invalid"
        let notFixture = await code { _ = try await c.request(sibling) }
        XCTAssertEqual(notFixture, .network) // unresolved, so it never reached the fixture address
        // the fixture host on another port is refused, not redirected
        var wrongPort = request(host: "fixture.example.invalid")
        wrongPort.components.port = 8443
        let port = await code { _ = try await c.request(wrongPort) }
        XCTAssertEqual(port, .badUrl)
        // plain http is refused for any other host
        var http = request(host: "other.example.invalid")
        http.components.scheme = "http"
        let scheme = await code { _ = try await c.request(http) }
        XCTAssertEqual(scheme, .badUrl)
        XCTAssertEqual(t.sent.count, 0)
    }

    func testFixtureArgumentParsing() {
        XCTAssertEqual(FixtureOverride.parse(arguments: ["app", "-ostrel-fixture", "fixture.example.invalid=192.168.1.5:8080"]), FixtureOverride(hostname: "fixture.example.invalid", ip: "192.168.1.5", port: 8080))
        XCTAssertNil(FixtureOverride.parse(arguments: ["app"]))
        XCTAssertNil(FixtureOverride.parse(arguments: ["app", "-ostrel-fixture"]))
        for bad in ["nohost", "x=1.2.3.4", "localhost=127.0.0.1:80", "fixture.example.invalid=::1:80", "fixture.example.invalid=1.2.3.4:0", "fixture.example.invalid=1.2.3.4:70000", "fixture.example.invalid=:80"] {
            XCTAssertNil(FixtureOverride.parse(value: bad), bad)
        }
    }
    #endif
}
