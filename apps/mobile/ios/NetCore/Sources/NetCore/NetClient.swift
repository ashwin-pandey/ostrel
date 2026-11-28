import Foundation

struct NetRequest {
    var id: String
    var components: RequestComponents
    var method: String
    var headers: [String: String]
    var body: Data?
    var timeoutMs: Int
    var saveTo: String?
}

struct NetResponse {
    var status: Int
    var headers: [String: [String]]
    var body: Data
    var remoteAddress: String?
}

enum TransportSink {
    case memory(limit: Int)
    /// The transport writes the body to this file (creating it); the client moves it into place afterwards.
    case file(URL, limit: Int)
}

struct TransportRequest {
    var id: String
    var url: URL
    var method: String
    var headers: [String: String]
    var body: Data?
    var timeout: TimeInterval
    var sink: TransportSink
}

struct TransportResponse {
    var status: Int
    var headers: [String: [String]]
    /// Empty when the body went to a file.
    var body: Data
    /// From `URLSessionTaskMetrics`; nil when unknown (never assume a value).
    var remoteAddress: String?
}

/// Sends one request exactly as given, never following a redirect, never using cookies or caches.
protocol Transport: Sendable {
    func send(_ request: TransportRequest) async throws -> TransportResponse
    func cancel(id: String)
}

/// Enforces the network boundary around a `Transport` (amendments E, K5): https and 443 only, no private addresses
/// before the request and none after it (a missing address fails closed), no redirects, no caller-set Host or Cookie,
/// bounded bodies, `saveTo` confined to the storage root.
final class NetClient: @unchecked Sendable {
    private let resolver: HostResolver
    private let transport: Transport
    private let root: URL
    private let lock = NSLock()
    private var running: [String: Task<NetResponse, Error>] = [:]
    #if DEBUG
    private let fixture: FixtureOverride?
    init(resolver: HostResolver, transport: Transport, root: URL, fixture: FixtureOverride? = nil) {
        self.resolver = resolver
        self.transport = transport
        self.root = root
        self.fixture = fixture
    }
    #else
    init(resolver: HostResolver, transport: Transport, root: URL) {
        self.resolver = resolver
        self.transport = transport
        self.root = root
    }
    #endif

    func request(_ r: NetRequest) async throws -> NetResponse {
        let task = Task { try await self.run(r) }
        lock.withLock { running[r.id] = task }
        defer { lock.withLock { running[r.id] = nil } }
        do {
            return try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
        } catch is CancellationError {
            throw NetError(.aborted, "the request was aborted")
        }
    }

    /// Cancels a request that is still running; it then fails with ABORTED. Unknown ids are ignored.
    func cancel(id: String) {
        let task = lock.withLock { running[id] }
        task?.cancel()
        transport.cancel(id: id)
    }

    private struct Target {
        var url: URL
        var headers: [String: String]
        var checkAddresses: Bool
    }

    private func target(for r: NetRequest) async throws -> Target {
        let c = r.components
        var headers = RequestPolicy.sanitize(r.headers)
        #if DEBUG
        if let f = fixture, f.matches(host: c.host), c.port == 443 {
            let path = try RequestPolicy.encodePathAndQuery(c.pathAndQuery)
            headers["host"] = f.hostname
            return Target(url: try RequestPolicy.build(scheme: "http", host: f.ip, port: f.port, encoded: path), headers: headers, checkAddresses: false)
        }
        #endif
        let url = try RequestPolicy.url(for: c)
        let addresses = try await resolver.resolve(c.host)
        if addresses.isEmpty { throw NetError(.network, "\(c.host) has no address") }
        if let bad = addresses.first(where: AddressPolicy.isPrivate) {
            throw NetError(.blockedAddress, "\(c.host) resolves to a private address (\(bad))")
        }
        return Target(url: url, headers: headers, checkAddresses: true)
    }

    private func run(_ r: NetRequest) async throws -> NetResponse {
        guard ["GET", "POST", "HEAD"].contains(r.method) else { throw NetError(.badUrl, "method not allowed") }
        let target = try await target(for: r)
        let saveTarget = try r.saveTo.map { try RequestPolicy.savePath($0, root: root) }
        let part = saveTarget.map { $0.appendingPathExtension("part") }
        let sink: TransportSink = part.map { .file($0, limit: RequestPolicy.maxFileBodyBytes) } ?? .memory(limit: RequestPolicy.maxMemoryBodyBytes)
        let discard = { if let part { try? FileManager.default.removeItem(at: part) } }

        let timeout = max(0.001, Double(r.timeoutMs) / 1000)
        let sent = TransportRequest(id: r.id, url: target.url, method: r.method, headers: target.headers, body: r.method == "POST" ? r.body : nil, timeout: timeout, sink: sink)
        if let part { try FileManager.default.createDirectory(at: part.deletingLastPathComponent(), withIntermediateDirectories: true) }

        let response: TransportResponse
        do {
            response = try await withTimeout(seconds: timeout, id: r.id) { try await self.transport.send(sent) }
        } catch {
            discard()
            throw error
        }

        if target.checkAddresses {
            guard let remote = response.remoteAddress else {
                discard()
                throw NetError(.blockedAddress, "the address that answered is unknown, so the response was discarded")
            }
            if AddressPolicy.isPrivate(remote) {
                discard()
                throw NetError(.blockedAddress, "the connection went to a private address (\(remote))")
            }
        }
        if response.body.count > RequestPolicy.maxMemoryBodyBytes {
            discard()
            throw NetError(.bodyTooLarge, "the response is larger than 10 MB")
        }
        if let part, let saveTarget {
            do {
                if FileManager.default.fileExists(atPath: saveTarget.path) {
                    _ = try FileManager.default.replaceItemAt(saveTarget, withItemAt: part)
                } else {
                    try FileManager.default.moveItem(at: part, to: saveTarget)
                }
            } catch {
                discard()
                throw NetError(.network, "could not store the response: \(error.localizedDescription)")
            }
        }
        return NetResponse(status: response.status, headers: response.headers, body: part == nil ? response.body : Data(), remoteAddress: response.remoteAddress)
    }

    /// Runs `work`, and if it takes longer than `seconds` cancels it (and the transport request) and throws TIMEOUT.
    private func withTimeout(seconds: TimeInterval, id: String, _ work: @escaping @Sendable () async throws -> TransportResponse) async throws -> TransportResponse {
        try await withThrowingTaskGroup(of: TransportResponse?.self) { group in
            group.addTask { try await work() }
            group.addTask {
                try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                return nil
            }
            defer { group.cancelAll() }
            guard let first = try await group.next() else { throw NetError(.network, "no result") }
            if let done = first { return done }
            transport.cancel(id: id)
            throw NetError(.timeout, "the request timed out")
        }
    }
}
