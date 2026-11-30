import XCTest
@testable import NetCore

/// A resolver that gives a public answer the first time and a private one every time after (a rebinding DNS server), and counts.
final class RebindingResolver: HostResolver, @unchecked Sendable {
    private let lock = NSLock()
    private(set) var calls = 0
    let first: [String]
    let later: [String]
    init(first: [String], later: [String]) { self.first = first; self.later = later }
    func resolve(_ host: String) async throws -> [String] {
        lock.withLock { calls += 1; return calls == 1 ? first : later }
    }
}

/// A resolver whose answers are held back until the test lets them go, and that records how many lookups ran at once.
final class GatedResolver: HostResolver, @unchecked Sendable {
    private let lock = NSLock()
    private var waiting: [CheckedContinuation<[String], Error>] = []
    private(set) var active = 0
    private(set) var maxActive = 0
    private(set) var started = 0
    let answer: [String]
    init(answer: [String] = ["93.184.216.34"]) { self.answer = answer }
    func resolve(_ host: String) async throws -> [String] {
        lock.withLock { active += 1; started += 1; maxActive = max(maxActive, active) }
        defer { lock.withLock { active -= 1 } }
        return try await withCheckedThrowingContinuation { c in lock.withLock { waiting.append(c) } }
    }
    func releaseAll() {
        let all = lock.withLock { let w = waiting; waiting = []; return w }
        all.forEach { $0.resume(returning: answer) }
    }
}

/// A resolver that never answers (a tarpit): the lookup parks a thread for as long as the system allows.
final class TarpitResolver: HostResolver, @unchecked Sendable {
    func resolve(_ host: String) async throws -> [String] {
        await withCheckedContinuation { (_: CheckedContinuation<Void, Never>) in }
        return []
    }
}

final class PinnedConnectTests: XCTestCase {
    var root: URL!
    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("pinned-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: root) }

    private func plain(_ host: String = "repo.example.invalid", path: String = "/x", id: String = "1", timeoutMs: Int = 5000) -> NetRequest {
        NetRequest(id: id, components: RequestComponents(scheme: "http", host: host, port: 80, pathAndQuery: path), method: "GET", headers: [:], body: nil, timeoutMs: timeoutMs, saveTo: nil)
    }
    private func secure(_ host: String = "repo.example.invalid", id: String = "1", timeoutMs: Int = 5000) -> NetRequest {
        NetRequest(id: id, components: RequestComponents(scheme: "https", host: host, port: 443, pathAndQuery: "/x"), method: "GET", headers: [:], body: nil, timeoutMs: timeoutMs, saveTo: nil)
    }
    private func respond(from ip: String) -> @Sendable (TransportRequest) async throws -> TransportResponse {
        { _ in TransportResponse(status: 200, headers: [:], body: Data("hi".utf8), remoteAddress: ip) }
    }

    // MARK: plain http is off unless it is switched on, and then it is pinned

    func testPlainHttpIsRefusedByDefault() async {
        let client = NetClient(resolver: StubResolver(["repo.example.invalid": [publicIP]]), transport: StubTransport(ok), root: root)
        do { _ = try await client.request(plain()); XCTFail("expected BAD_URL") } catch { XCTAssertEqual((error as? NetError)?.code, .badUrl) }
    }

    func testPlainHttpNeedsPortEighty() async {
        let client = NetClient(resolver: StubResolver(["repo.example.invalid": [publicIP]]), transport: StubTransport(ok), root: root, allowPlainHttp: true)
        var r = plain()
        r.components.port = 8080
        do { _ = try await client.request(r); XCTFail("expected BAD_URL") } catch { XCTAssertEqual((error as? NetError)?.code, .badUrl) }
    }

    func testAPlainHttpRequestGoesToTheVettedAddressNotTheName() async throws {
        let transport = StubTransport(respond(from: "203.0.114.7"))
        let client = NetClient(resolver: StubResolver(["repo.example.invalid": ["203.0.114.7"]]), transport: transport, root: root, allowPlainHttp: true)
        _ = try await client.request(plain(path: "/a/b?c=1"))
        let sent = try XCTUnwrap(transport.sent.first)
        XCTAssertEqual(sent.url.absoluteString, "http://203.0.114.7/a/b?c=1")
        XCTAssertEqual(sent.headers["host"], "repo.example.invalid") // the original name travels as the Host header
        XCTAssertEqual(sent.pinnedAddress, "203.0.114.7")
    }

    func testARebindingResolverCannotRedirectAPlainHttpRequest() async throws {
        // public at the check, private at the connect: the request is built from the first answer and the name is never asked again
        let resolver = RebindingResolver(first: ["203.0.114.7"], later: ["10.0.0.5"])
        let transport = StubTransport(respond(from: "203.0.114.7"))
        let client = NetClient(resolver: resolver, transport: transport, root: root, allowPlainHttp: true)
        _ = try await client.request(plain())
        XCTAssertEqual(resolver.calls, 1)
        let sent = try XCTUnwrap(transport.sent.first)
        XCTAssertEqual(sent.url.host, "203.0.114.7")
        XCTAssertNotEqual(sent.url.host, "repo.example.invalid")
        XCTAssertFalse(sent.url.absoluteString.contains("10.0.0.5"))
    }

    func testAnIpv6AnswerIsBracketedInThePinnedUrl() async throws {
        let transport = StubTransport(respond(from: "2606:2800:220:1:248:1893:25c8:1946"))
        let client = NetClient(resolver: StubResolver(["repo.example.invalid": ["2606:2800:220:1:248:1893:25c8:1946"]]), transport: transport, root: root, allowPlainHttp: true)
        _ = try await client.request(plain())
        XCTAssertEqual(transport.sent.first?.url.absoluteString, "http://[2606:2800:220:1:248:1893:25c8:1946]/x")
    }

    func testAPrivateAnswerIsStillRefusedBeforeAnythingIsSent() async {
        let transport = StubTransport(ok)
        let client = NetClient(resolver: StubResolver(["repo.example.invalid": [publicIP, "10.0.0.5"]]), transport: transport, root: root, allowPlainHttp: true)
        do { _ = try await client.request(plain()); XCTFail("expected BLOCKED_ADDRESS") } catch { XCTAssertEqual((error as? NetError)?.code, .blockedAddress) }
        XCTAssertTrue(transport.sent.isEmpty)
    }

    func testTheAnsweringAddressIsStillCheckedAfterwards() async {
        let transport = StubTransport(respond(from: "10.0.0.5"))
        let client = NetClient(resolver: StubResolver(["repo.example.invalid": [publicIP]]), transport: transport, root: root, allowPlainHttp: true)
        do { _ = try await client.request(plain()); XCTFail("expected BLOCKED_ADDRESS") } catch { XCTAssertEqual((error as? NetError)?.code, .blockedAddress) }
    }

    func testHttpsKeepsTheNameForTlsButCarriesTheVettedAddress() async throws {
        // The certificate check needs the name, and it fails before any request byte is sent to a host that is not the named one.
        let transport = StubTransport(ok)
        let client = NetClient(resolver: StubResolver(["repo.example.invalid": [publicIP]]), transport: transport, root: root)
        _ = try await client.request(secure())
        let sent = try XCTUnwrap(transport.sent.first)
        XCTAssertEqual(sent.url.host, "repo.example.invalid")
        XCTAssertEqual(sent.pinnedAddress, publicIP)
    }

    // MARK: NC-02 resolution has a timeout and a cap

    func testALookupThatNeverReturnsEndsTheRequestAtItsTimeout() async throws {
        let client = NetClient(resolver: TarpitResolver(), transport: StubTransport(ok), root: root)
        let t0 = Date()
        do { _ = try await client.request(secure(timeoutMs: 1000)); XCTFail("expected TIMEOUT") } catch { XCTAssertEqual((error as? NetError)?.code, .timeout) }
        XCTAssertLessThan(Date().timeIntervalSince(t0), 1.6)
    }

    func testAStuckLookupDoesNotBlockAnotherRequest() async throws {
        let resolver = MixedResolver(stuck: "tarpit.example.invalid", answer: ["repo.example.invalid": [publicIP]])
        let client = NetClient(resolver: resolver, transport: StubTransport(ok), root: root)
        let stuck = Task { try await client.request(self.secure("tarpit.example.invalid", id: "slow", timeoutMs: 1500)) }
        try await Task.sleep(nanoseconds: 100_000_000)
        let res = try await client.request(secure("repo.example.invalid", id: "fast"))
        XCTAssertEqual(res.status, 200)
        _ = try? await stuck.value
    }

    func testCancellingARequestEndsItsLookupWait() async throws {
        let client = NetClient(resolver: TarpitResolver(), transport: StubTransport(ok), root: root)
        let t0 = Date()
        let task = Task { try await client.request(self.secure(timeoutMs: 30_000)) }
        try await Task.sleep(nanoseconds: 150_000_000)
        client.cancel(id: "1")
        do { _ = try await task.value; XCTFail("expected ABORTED") } catch { XCTAssertEqual((error as? NetError)?.code, .aborted) }
        XCTAssertLessThan(Date().timeIntervalSince(t0), 2)
    }

    func testAtMostEightLookupsRunAtOnce() async throws {
        let resolver = GatedResolver()
        let client = NetClient(resolver: resolver, transport: StubTransport(ok), root: root)
        let tasks = (0..<20).map { i in Task { try await client.request(self.secure("h\(i).example.invalid", id: "r\(i)", timeoutMs: 10_000)) } }
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertLessThanOrEqual(resolver.maxActive, 8)
        XCTAssertEqual(resolver.started, 8)
        for _ in 0..<5 { resolver.releaseAll(); try await Task.sleep(nanoseconds: 100_000_000) }
        for t in tasks { _ = try await t.value }
        XCTAssertLessThanOrEqual(resolver.maxActive, 8)
        XCTAssertEqual(resolver.started, 20)
    }

    // MARK: a bad connection: many requests to one host that does not answer

    func testRequestsToTheSameHostShareOneLookup() async throws {
        let resolver = GatedResolver()
        let client = NetClient(resolver: resolver, transport: StubTransport(ok), root: root)
        let tasks = (0..<20).map { i in Task { try await client.request(self.secure("covers.example.invalid", id: "r\(i)", timeoutMs: 10_000)) } }
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(resolver.started, 1) // twenty covers from one host are one name lookup, not twenty
        resolver.releaseAll()
        for t in tasks { let r = try await t.value; XCTAssertEqual(r.status, 200) }
        XCTAssertEqual(resolver.started, 1)
    }

    func testAHostThatDoesNotAnswerDoesNotStarveOtherHosts() async throws {
        let resolver = MixedResolver(stuck: "covers.example.invalid", answer: ["repo.example.invalid": [publicIP]])
        let client = NetClient(resolver: resolver, transport: StubTransport(ok), root: root)
        let stuck = (0..<30).map { i in Task { try? await client.request(self.secure("covers.example.invalid", id: "c\(i)", timeoutMs: 1500)) } }
        try await Task.sleep(nanoseconds: 150_000_000)
        let t0 = Date()
        let res = try await client.request(secure("repo.example.invalid", id: "api", timeoutMs: 3000))
        XCTAssertEqual(res.status, 200)
        XCTAssertLessThan(Date().timeIntervalSince(t0), 0.5)
        for t in stuck { _ = await t.value }
    }

    func testOneRequestGivingUpDoesNotEndTheLookupOthersWaitFor() async throws {
        let resolver = GatedResolver()
        let client = NetClient(resolver: resolver, transport: StubTransport(ok), root: root)
        let short = Task { try? await client.request(self.secure("covers.example.invalid", id: "short", timeoutMs: 200)) }
        let long = Task { try await client.request(self.secure("covers.example.invalid", id: "long", timeoutMs: 10_000)) }
        _ = await short.value // the short one timed out while the lookup is still running
        resolver.releaseAll()
        let r = try await long.value
        XCTAssertEqual(r.status, 200)
        XCTAssertEqual(resolver.started, 1)
    }

    func testALookupThatEveryoneGaveUpOnIsNotJoinedByTheNextRequestForever() async throws {
        let resolver = GatedResolver()
        let client = NetClient(resolver: resolver, transport: StubTransport(ok), root: root)
        _ = try? await client.request(secure("covers.example.invalid", id: "a", timeoutMs: 150))
        resolver.releaseAll() // the first lookup finally returns
        try await Task.sleep(nanoseconds: 100_000_000)
        let again = Task { try await client.request(self.secure("covers.example.invalid", id: "b", timeoutMs: 5000)) }
        try await Task.sleep(nanoseconds: 200_000_000)
        resolver.releaseAll()
        let r = try await again.value
        XCTAssertEqual(r.status, 200) // a fresh lookup, not a stale answer or a hang
    }

    func testRequestsWaitingForALookupSlotStillTimeOut() async throws {
        let resolver = GatedResolver()
        let client = NetClient(resolver: resolver, transport: StubTransport(ok), root: root)
        let busy = (0..<8).map { i in Task { try? await client.request(self.secure("h\(i).example.invalid", id: "r\(i)", timeoutMs: 20_000)) } }
        try await Task.sleep(nanoseconds: 200_000_000)
        let t0 = Date()
        do { _ = try await client.request(secure("late.example.invalid", id: "late", timeoutMs: 700)); XCTFail("expected TIMEOUT") } catch { XCTAssertEqual((error as? NetError)?.code, .timeout) }
        XCTAssertLessThan(Date().timeIntervalSince(t0), 1.5)
        XCTAssertEqual(resolver.started, 8) // the waiting request never started a lookup after it gave up
        resolver.releaseAll()
        for t in busy { _ = await t.value }
        XCTAssertEqual(resolver.started, 8)
    }
}

/// One host never answers; the others come from a table.
final class MixedResolver: HostResolver, @unchecked Sendable {
    let stuck: String
    let answer: [String: [String]]
    init(stuck: String, answer: [String: [String]]) { self.stuck = stuck; self.answer = answer }
    func resolve(_ host: String) async throws -> [String] {
        if host == stuck { await withCheckedContinuation { (_: CheckedContinuation<Void, Never>) in } }
        return answer[host] ?? []
    }
}
