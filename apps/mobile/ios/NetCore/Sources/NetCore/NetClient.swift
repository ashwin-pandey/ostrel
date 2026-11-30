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
    /// The address the host vetted for this request. A plain http request is already built against it (literal address and the
    /// name as the Host header). https keeps the name for TLS: the certificate has to match it before any request byte is sent, and
    /// a transport that can connect to this address with the name as the TLS server name should do so.
    var pinnedAddress: String? = nil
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
    /// Cancels that arrived before their request registered itself (the bridge handles `cancel` without waiting for `request`'s task
    /// to start). Bounded, oldest first out; ids are never reused, so a stale one is harmless.
    private var earlyCancels: [String] = []
    static let maxEarlyCancels = 256
    /// The name lookups in flight, by host: requests for one host wait for one lookup instead of each taking a slot.
    private var flights: [String: [OneShot<[String]>]] = [:]
    private let allowPlainHttp: Bool
    private let lookups = LookupGate(limit: NetClient.maxConcurrentLookups)
    /// A tarpit domain must not park a thread per request: at most this many name lookups run at once.
    static let maxConcurrentLookups = 8
    #if DEBUG
    private let fixture: FixtureOverride?
    init(resolver: HostResolver, transport: Transport, root: URL, fixture: FixtureOverride? = nil, allowPlainHttp: Bool = false) {
        self.resolver = resolver
        self.transport = transport
        self.root = root
        self.fixture = fixture
        self.allowPlainHttp = allowPlainHttp
    }
    #else
    init(resolver: HostResolver, transport: Transport, root: URL, allowPlainHttp: Bool = false) {
        self.resolver = resolver
        self.transport = transport
        self.root = root
        self.allowPlainHttp = allowPlainHttp
    }
    #endif

    func request(_ r: NetRequest) async throws -> NetResponse {
        let task = Task { try await self.run(r) }
        let alreadyCancelled = lock.withLock { () -> Bool in
            if let i = earlyCancels.firstIndex(of: r.id) {
                earlyCancels.remove(at: i)
                return true
            }
            running[r.id] = task
            return false
        }
        if alreadyCancelled {
            task.cancel()
            _ = try? await task.value
            throw NetError(.aborted, "the request was aborted")
        }
        defer { lock.withLock { running[r.id] = nil } }
        do {
            return try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
        } catch is CancellationError {
            throw NetError(.aborted, "the request was aborted")
        }
    }

    /// Cancels a request that is still running; it then fails with ABORTED. Unknown ids are ignored.
    func cancel(id: String) {
        let task = lock.withLock { () -> Task<NetResponse, Error>? in
            guard let t = running[id] else {
                earlyCancels.append(id)
                if earlyCancels.count > NetClient.maxEarlyCancels { earlyCancels.removeFirst(earlyCancels.count - NetClient.maxEarlyCancels) }
                return nil
            }
            return t
        }
        task?.cancel()
        transport.cancel(id: id)
    }

    private struct Target {
        var url: URL
        var headers: [String: String]
        var checkAddresses: Bool
        var pinned: String? = nil
    }

    private func target(for r: NetRequest, timeout: TimeInterval) async throws -> Target {
        let c = r.components
        var headers = RequestPolicy.sanitize(r.headers)
        #if DEBUG
        if let f = fixture, f.matches(host: c.host), c.port == 443 {
            let path = try RequestPolicy.encodePathAndQuery(c.pathAndQuery)
            headers["host"] = f.hostname
            return Target(url: try RequestPolicy.build(scheme: "http", host: f.ip, port: f.port, encoded: path), headers: headers, checkAddresses: false)
        }
        #endif
        let url = try RequestPolicy.url(for: c, allowPlainHttp: allowPlainHttp)
        // One lookup per request, bounded in time and in number. The answer that passes the check is the one that is used.
        let addresses = try await lookup(c.host, within: timeout)
        if addresses.isEmpty { throw NetError(.network, "\(c.host) has no address") }
        if let bad = addresses.first(where: AddressPolicy.isPrivate) {
            throw NetError(.blockedAddress, "\(c.host) resolves to a private address (\(bad))")
        }
        let vetted = addresses[0]
        if c.scheme == "http" {
            // Plain http has no certificate to catch a second, different answer from the name: connect to the vetted address itself and
            // keep the name as the Host header, so the name is never asked again.
            let literal = vetted.contains(":") ? "[\(vetted)]" : vetted
            let encoded = try RequestPolicy.encodePathAndQuery(c.pathAndQuery)
            headers["host"] = c.host
            return Target(url: try RequestPolicy.build(scheme: "http", host: literal, port: nil, encoded: encoded), headers: headers, checkAddresses: true, pinned: vetted)
        }
        return Target(url: url, headers: headers, checkAddresses: true, pinned: vetted)
    }

    private func run(_ r: NetRequest) async throws -> NetResponse {
        guard ["GET", "POST", "HEAD"].contains(r.method) else { throw NetError(.badUrl, "method not allowed") }
        let started = Date()
        let timeout = max(0.001, Double(r.timeoutMs) / 1000)
        let target = try await target(for: r, timeout: timeout)
        let saveTarget = try r.saveTo.map { try RequestPolicy.savePath($0, root: root) }
        let part = saveTarget.map { $0.appendingPathExtension("part") }
        let sink: TransportSink = part.map { .file($0, limit: RequestPolicy.maxFileBodyBytes) } ?? .memory(limit: RequestPolicy.maxMemoryBodyBytes)
        let discard = { if let part { try? FileManager.default.removeItem(at: part) } }

        // The name lookup and the transfer share one budget: what the lookup used is not given again.
        let remaining = max(0.001, timeout - Date().timeIntervalSince(started))
        let sent = TransportRequest(id: r.id, url: target.url, method: r.method, headers: target.headers, body: r.method == "POST" ? r.body : nil, timeout: remaining, sink: sink, pinnedAddress: target.pinned)
        if let part { try FileManager.default.createDirectory(at: part.deletingLastPathComponent(), withIntermediateDirectories: true) }

        let response: TransportResponse
        do {
            response = try await withTimeout(seconds: remaining, id: r.id) { try await self.transport.send(sent) }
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

// MARK: Name lookups: bounded in time and in number (NC-02)

extension NetClient {
    /// Resolves `host` within `timeout` seconds and honouring cancellation. The system lookup itself cannot be interrupted, so the
    /// request stops waiting for it (TIMEOUT or ABORTED) while the gate keeps counting it until it really returns: a tarpit domain
    /// can hold at most `maxConcurrentLookups` threads, and requests waiting for a free slot time out like any other.
    fileprivate func lookup(_ host: String, within timeout: TimeInterval) async throws -> [String] {
        let outcome = OneShot<[String]>()
        let resolver = self.resolver
        let gate = self.lookups
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<[String], Error>) in
                outcome.onFinish { continuation.resume(with: $0) }
                // Requests for one host share one lookup (twenty covers from one site must not take twenty of the eight slots, and a
                // site that does not answer must not starve every other site). Each request keeps its own timeout and cancellation.
                let first = lock.withLock { () -> Bool in
                    var waiting = flights[host] ?? []
                    let isFirst = waiting.isEmpty
                    if waiting.count > 64 { waiting.removeAll { $0.isFinished } }
                    waiting.append(outcome)
                    flights[host] = waiting
                    return isFirst
                }
                if first {
                    Task {
                        await gate.acquire()
                        // Every request that wanted this lookup may have given up while it waited for a slot: then none is started.
                        let wanted = self.lock.withLock { () -> Bool in
                            let live = self.flights[host]?.contains { !$0.isFinished } ?? false
                            if !live { self.flights[host] = nil }
                            return live
                        }
                        guard wanted else { await gate.release(); return }
                        let result: Result<[String], Error>
                        do { result = .success(try await resolver.resolve(host)) } catch { result = .failure(error) }
                        await gate.release()
                        let waiting = self.lock.withLock { self.flights.removeValue(forKey: host) ?? [] }
                        for w in waiting { w.finish(result) }
                    }
                }
                Task {
                    try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
                    outcome.finish(.failure(NetError(.timeout, "looking up \(host) took too long")))
                }
            }
        } onCancel: {
            outcome.finish(.failure(CancellationError()))
        }
    }
}

/// Counts running lookups and queues the rest.
actor LookupGate {
    private let limit: Int
    private var active = 0
    private var waiters: [CheckedContinuation<Void, Never>] = []
    init(limit: Int) { self.limit = limit }

    func acquire() async {
        if active < limit {
            active += 1
            return
        }
        await withCheckedContinuation { waiters.append($0) }
    }

    func release() {
        if waiters.isEmpty { active -= 1 } else { waiters.removeFirst().resume() }
    }
}

/// Finishes exactly once, from whichever of several tasks gets there first. A result that arrives before the handler is attached
/// (a request cancelled before its lookup began) is kept and handed over when the handler is attached, never lost.
final class OneShot<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false
    private var result: Result<Value, Error>?
    private var handler: ((Result<Value, Error>) -> Void)?
    var isFinished: Bool { lock.withLock { done } }

    func onFinish(_ callback: @escaping (Result<Value, Error>) -> Void) {
        let ready: Result<Value, Error>? = lock.withLock {
            if let result { return result }
            handler = callback
            return nil
        }
        if let ready { callback(ready) }
    }

    func finish(_ outcome: Result<Value, Error>) {
        let callback: ((Result<Value, Error>) -> Void)? = lock.withLock {
            if done { return nil }
            done = true
            result = outcome
            return handler
        }
        callback?(outcome)
    }
}
