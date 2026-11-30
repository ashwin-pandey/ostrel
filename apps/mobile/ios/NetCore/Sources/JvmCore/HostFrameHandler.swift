import Foundation

public struct RpcError: Error, Equatable {
    public let code: String
    public let message: String
    public init(code: String, message: String) { self.code = code; self.message = message }
}

public struct JvmNetRequest: Equatable {
    public let id: String
    public let callId: String
    public let method: String
    public let url: String
    public let headers: [[String]]
    public let bodyFile: String?
    public let bodyBase64: String?
    public let timeoutMs: Int
    /// The size the jar declared for a file body, when it said.
    public let bodyBytes: Int?
}

public enum NetOutcome {
    case response(status: Int, headers: [[String]], finalUrl: String, bodyFile: String?, bytes: Int)
    /// A small body carried inside the frame (at most 64 KiB), as base64.
    case inline(status: Int, headers: [[String]], finalUrl: String, bodyBase64: String)
    case failure(code: String, message: String)
}

public struct WebOpenRequest: Equatable {
    public let viewId: String
    public let callId: String
    public let sourceKey: String?
    public let url: String
    public let userAgent: String
    public let visible: Bool
    public let timeoutMs: Int
    /// Seconds after which a hidden view is shown to the person (the host's decision; nil for a view that is already visible).
    public let escalateAfter: Double?
}

public enum WebSolveResult {
    /// A clearance cookie appeared.
    case solved(url: String, cookies: [ExtCookie])
    /// The page the solve started from loaded with no challenge in front of it (the site did not ask after all).
    case passed(url: String, cookies: [ExtCookie])
    case failed(code: String)
}

/// What the host tells core after a solve: the filtered cookies for that host. Core stores them in the source's jar.
public struct WebSolved: Equatable {
    public let callId: String
    public let sourceKey: String?
    public let url: String
    public let cookies: [ExtCookie]
}

/// The extension WebView and its core hand-off, injected so the frame logic is testable (J7.1).
public struct WebHooks {
    /// The host-owned User-Agent constant; `web.open` must carry exactly this string.
    public let expectedUserAgent: String
    public let open: (WebOpenRequest, @escaping (WebSolveResult) -> Void) -> Void
    public let cancel: (String) -> Void
    /// Hands the cookies to core; the closure passed in is called when core has stored them.
    public let solved: (WebSolved, @escaping () -> Void) -> Void
    /// Runs the closure once after the given seconds (on the handler's queue). The plugin supplies a real timer.
    public let afterDelay: (Double, @escaping () -> Void) -> Void

    public init(expectedUserAgent: String, open: @escaping (WebOpenRequest, @escaping (WebSolveResult) -> Void) -> Void,
                cancel: @escaping (String) -> Void, solved: @escaping (WebSolved, @escaping () -> Void) -> Void,
                afterDelay: @escaping (Double, @escaping () -> Void) -> Void) {
        self.expectedUserAgent = expectedUserAgent; self.open = open; self.cancel = cancel; self.solved = solved; self.afterDelay = afterDelay
    }
}

/// The host's side of docs/JVM_LOOPBACK_PROTOCOL.md: handshake, RPC bookkeeping, and answering the jar's network
/// requests through an injected gateway handler. It owns no socket and no timers; the plugin feeds it frames and
/// supplies `send`, `close` and `net`. Not thread-safe by itself: the plugin calls it on one serial queue.
public final class HostFrameHandler {
    public static let maxTimeoutMs = 120_000
    /// The budget the host gives an `apk.load` (the jar's own cap is 600 s): the first load of a big extension converts its code.
    public static let loadTimeoutMs = 300_000
    /// Largest request body the host forwards to core (protocol section 4.2).
    public static let maxRequestBodyBytes = 2 * 1024 * 1024
    /// Bodies carried inside a frame as base64 stay under this; anything larger travels as a file (protocol section 5).
    public static let maxInlineBodyBytes = 64 * 1024
    /// How long core has to store a solve's cookies and ack before the solve is failed (`internal`).
    public static let solvedAckTimeoutSeconds = 10.0
    public static let allowedMethods: Set<String> = ["GET", "POST", "HEAD"]

    private let send: (Data) -> Void
    private let close: (Int) -> Void
    private let net: (JvmNetRequest, @escaping (NetOutcome) -> Void) -> Void
    private let web: WebHooks?
    private let netAbort: ((String) -> Void)?
    private var netInFlight: Set<String> = []
    private var coordinator = ChallengeCoordinator()
    private var views: [String: (callId: String, host: String)] = [:]
    private var nextView = 0
    /// When each web view was opened, for the elapsed time in the challenge story.
    private var webOpenedAt: [String: Double] = [:]
    private var pending: [String: (Result<Data, RpcError>) -> Void] = [:]
    private var nextId = 0
    /// Net requests in flight, by request id, with the call each belongs to (S-03).
    private var netCallOf: [String: String] = [:]
    /// The package of each call in flight, to check the package a request says it belongs to.
    private var callPackage: [String: String] = [:]
    public static let maxNetInFlightPerCall = 8
    public static let maxNetInFlightTotal = 32
    public var netInFlightCount: Int { netInFlight.count }

    /// An id nobody can guess (80 random bits): the jar's code cannot name another call's id, and cannot invent one that the host
    /// would take for a running call (N-02, S-01).
    static func randomId() -> String {
        var g = SystemRandomNumberGenerator()
        return "c" + (0..<10).map { _ in String(format: "%02x", UInt8.random(in: 0...255, using: &g)) }.joined()
    }

    private func newRequestId() -> String {
        var id = Self.randomId()
        while pending[id] != nil { id = Self.randomId() }
        return id
    }

    private func releaseNet(_ id: String) -> Bool {
        netCallOf[id] = nil
        return netInFlight.remove(id) != nil
    }
    private let log: ((String) -> Void)?
    private let now: () -> Double
    /// When a request was first seen (sent or received), by id, until its answer passes. For the elapsed time in the log.
    private var marks: [String: Double] = [:]
    private static let requestTypes: Set<String> = ["hello", "rpc.call", "apk.load", "apk.unload", "apk.inspect", "status.get", "net.request", "web.open", "web.close", "web.eval", "cookie.get", "cookie.set", "ping", "trim"]

    public private(set) var isReady = false
    public private(set) var maxCalls = 4
    public static let maxCallsLimit = 8
    /// Library versions the jar supports, as it sends them (`"1.4"`).
    public private(set) var libs: [String] = []
    /// The jar's version from `ready`, kept only when it is a plain version string.
    public private(set) var serverVersion: String?
    public private(set) var overloadedSeen = false
    public func clearOverloaded() { overloadedSeen = false }
    public private(set) var lastStatus: [String: Any]?
    /// Called for every valid `load.progress` of a load in flight.
    public var onLoadProgress: ((LoadProgress) -> Void)?
    /// Called when a challenge solve starts for a call (the host accepted its `web.open`) and when it ends (`web.done`, a failed
    /// solve, a closed view, the end of the call, or the connection closing). Once per solve and per edge.
    public var onSolveState: ((SolveState) -> Void)?
    /// The call each running solve belongs to, by view.
    private var solving: [String: String] = [:]

    public init(send: @escaping (Data) -> Void, close: @escaping (Int) -> Void,
                net: @escaping (JvmNetRequest, @escaping (NetOutcome) -> Void) -> Void, netAbort: ((String) -> Void)? = nil, web: WebHooks? = nil,
                log: ((String) -> Void)? = nil, now: @escaping () -> Double = { Date().timeIntervalSince1970 }) {
        self.log = log
        self.now = now
        self.web = web
        self.netAbort = netAbort
        self.send = send
        self.close = close
        self.net = net
    }

    /// The jar replies to `hello` with `ready`; the host waits for it before sending anything else.
    public static func hostDeadlineMs(forJarTimeoutMs jar: Int) -> Int { jar + 5_000 }

    public func start() {
        // `userAgent` is the host-owned constant: the jar's HTTP client sends it by default, and the extension WebView sends
        // the same string, because a clearance cookie is bound to it. A jar that does not know the field ignores it.
        emit(["v": 1, "t": "hello", "id": "hello", "host": "ostrel-ios", "caps": ["net"], "userAgent": ExtWebPolicy.hostUserAgent])
    }

    /// A memory warning: ask the jar to drop its caches and collect. A jar that does not know `trim` answers `err` (unsupported),
    /// which is ignored; the VM keeps running either way. Nothing is sent before the jar is ready.
    public func trimMemory() {
        guard isReady else { return }
        nextId += 1
        emit(["v": 1, "t": "trim", "id": "t\(nextId)"])
    }

    @discardableResult
    public func call(pkg: String, sourceKey: String? = nil, method: String, args: [Any], timeoutMs: Int,
                     completion: @escaping (Result<Data, RpcError>) -> Void) -> String? {
        guard isReady else { completion(.failure(RpcError(code: "internal", message: "jar not ready"))); return nil }
        guard timeoutMs > 0, timeoutMs <= Self.maxTimeoutMs else {
            completion(.failure(RpcError(code: "bad_request", message: "timeoutMs out of range"))); return nil
        }
        let id = newRequestId()
        pending[id] = completion
        callPackage[id] = pkg
        var frame: [String: Any] = ["v": 1, "t": "rpc.call", "id": id, "pkg": pkg, "method": method, "args": args, "timeoutMs": timeoutMs]
        if let sourceKey { frame["sourceKey"] = sourceKey }
        emit(frame)
        return id
    }

    private static func isSafePkg(_ pkg: String) -> Bool {
        !pkg.isEmpty && pkg.utf8.count <= 128 && pkg.utf8.allSatisfy { ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x41 && $0 <= 0x5A) || ($0 >= 0x61 && $0 <= 0x7A) || $0 == 0x2E || $0 == 0x5F || $0 == 0x2D }
    }

    private static func isSha256Hex(_ s: String) -> Bool {
        s.utf8.count == 64 && s.utf8.allSatisfy { ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x61 && $0 <= 0x66) || ($0 >= 0x41 && $0 <= 0x46) }
    }

    /// Asks the jar to load an APK that is already in the shared folder (`file` is a name there). The jar checks the
    /// hash itself; the answer is its `rpc.result` (sources and the APK's metadata).
    @discardableResult
    public func loadApk(pkg: String, file: String, sha256: String, timeoutMs: Int = HostFrameHandler.loadTimeoutMs, completion: @escaping (Result<Data, RpcError>) -> Void) -> String? {
        guard Self.isSafePkg(pkg), FrameEnvelope.isSafeFileName(file), Self.isSha256Hex(sha256) else {
            completion(.failure(RpcError(code: "bad_request", message: "bad pkg, file name or hash"))); return nil
        }
        return sendRequest("apk.load", ["pkg": pkg, "file": file, "sha256": sha256, "timeoutMs": LoadDeadline.clampedTimeoutMs(timeoutMs)], completion)
    }

    /// Asks the jar to verify an APK in the shared folder and report its facts (package, versions, verified signer,
    /// permissions) without loading it. The jar leaves `sources` empty on purpose; core takes them from the index.
    @discardableResult
    public func inspectApk(file: String, completion: @escaping (Result<Data, RpcError>) -> Void) -> String? {
        guard FrameEnvelope.isSafeFileName(file) else { completion(.failure(RpcError(code: "bad_request", message: "bad file name"))); return nil }
        return sendRequest("apk.inspect", ["file": file], completion)
    }

    @discardableResult
    public func unloadApk(pkg: String, completion: @escaping (Result<Data, RpcError>) -> Void) -> String? {
        guard Self.isSafePkg(pkg) else { completion(.failure(RpcError(code: "bad_request", message: "bad pkg"))); return nil }
        return sendRequest("apk.unload", ["pkg": pkg], completion)
    }

    private func sendRequest(_ type: String, _ fields: [String: Any], _ completion: @escaping (Result<Data, RpcError>) -> Void) -> String? {
        guard isReady else { completion(.failure(RpcError(code: "internal", message: "jar not ready"))); return nil }
        let id = newRequestId()
        pending[id] = completion
        var frame: [String: Any] = ["v": 1, "t": type, "id": id]
        for (k, v) in fields { frame[k] = v }
        emit(frame)
        return id
    }

    public func cancel(id: String) {
        guard pending[id] != nil else { return }
        nextId += 1
        emit(["v": 1, "t": "rpc.cancel", "id": "x\(nextId)", "target": id])
    }

    public func connectionClosed() {
        isReady = false
        for viewId in Array(views.keys) { closeView(viewId) }
        let inFlight = netInFlight
        netInFlight = []
        netCallOf = [:]
        for id in inFlight { netAbort?(id) }
        let all = pending
        pending = [:]
        callPackage = [:]
        for (_, done) in all { done(.failure(RpcError(code: "internal", message: "connection closed"))) }
    }

    public func receive(_ data: Data) {
        switch FrameEnvelope.parse(data) {
        case .failure(.tooLarge): refuseOversized(data)
        case .failure: close(4400)
        case .success(let frame): handle(frame)
        }
    }

    /// A frame over the limit used to close the whole channel, so one oversized request from one extension ended every extension's
    /// calls. A `net.request` is now answered with `net.err` (too_large) and the channel stays; anything else, or a frame whose header
    /// cannot be read from its first bytes, still closes it.
    private func refuseOversized(_ data: Data) {
        let head = String(decoding: data.prefix(1024), as: UTF8.self)
        func match(_ pattern: String) -> String? {
            guard let r = head.range(of: pattern, options: .regularExpression) else { return nil }
            return String(head[r])
        }
        guard match("\"t\"\\s*:\\s*\"net\\.request\"") != nil,
              let found = match("\"id\"\\s*:\\s*\"[A-Za-z0-9_-]{1,64}\""),
              let id = found.split(separator: "\"").dropFirst(2).first.map(String.init) else { return close(4413) }
        flow("[JvmServer] <- net.request too large id=\(id)")
        netErr(id, "too_large", "the request frame is over 1 MiB")
    }

    private func handle(_ frame: FrameEnvelope) {
        guard let obj = (try? JSONSerialization.jsonObject(with: frame.data)) as? [String: Any] else { return close(4400) }
        logReceived(frame, obj)
        if !isReady {
            guard frame.type == "ready" else { return close(4400) }
            isReady = true
            // What the jar says about itself is bounded: no huge concurrency, and only plain library versions.
            maxCalls = (obj["maxCalls"] as? Int).map { min(max($0, 1), Self.maxCallsLimit) } ?? 4
            libs = Array(((obj["libs"] as? [Any]) ?? []).compactMap { $0 as? String }.filter { $0.range(of: "^[0-9][0-9.]{0,15}$", options: .regularExpression) != nil }.prefix(16))
            serverVersion = (obj["server"] as? String).flatMap { $0.range(of: "^[A-Za-z0-9._+-]{1,64}$", options: .regularExpression) != nil ? $0 : nil }
            return
        }
        switch frame.type {
        case "ping": emit(["v": 1, "t": "pong", "id": frame.id])
        case "pong", "ready": break
        // The jar answered one of our requests with an error (for example `trim` on a jar that does not know it): nothing to do, and
        // above all no reply, which would bounce back and forth.
        case "err": break
        // The jar's answer to `trim`.
        case "trim.ok": break
        case "status": lastStatus = obj
        case "rpc.result": finish(frame.id, obj)
        case "load.progress": handleLoadProgress(frame.id, obj)
        case "net.request": handleNet(frame.id, obj)
        case "net.abort":
            if let target = obj["target"] as? String, releaseNet(target) { netAbort?(target) }
        case "web.open": handleWebOpen(frame.id, obj)
        case "web.close": handleWebClose(frame.id, obj)
        case "web.eval": webErr(frame.id, "unsupported", "web.eval is not supported")
        case "cookie.get", "cookie.set":
            emit(["v": 1, "t": "cookie.err", "id": frame.id, "code": "unsupported", "message": "cookies live in the core jar"])
        default: emit(["v": 1, "t": "err", "id": frame.id, "code": "unsupported", "message": "unknown frame type"])
        }
    }

    /// The jar says an `apk.load` is still working. Anything that is not a known load, a known step and a whole number is ignored.
    private func handleLoadProgress(_ id: String, _ obj: [String: Any]) {
        guard pending[id] != nil, let step = obj["step"] as? String, step == "converting" || step == "starting",
              let elapsed = obj["elapsedMs"] as? Int, elapsed >= 0 else { return }
        onLoadProgress?(LoadProgress(id: id, step: step, elapsedMs: elapsed))
    }

    private func finish(_ id: String, _ obj: [String: Any]) {
        guard let done = pending.removeValue(forKey: id) else { return }
        callPackage[id] = nil
        for (viewId, v) in views where v.callId == id { closeView(viewId) }
        coordinator.finish(callId: id)
        if (obj["ok"] as? Bool) == true {
            let value = obj["value"] ?? NSNull()
            let data = (try? JSONSerialization.data(withJSONObject: value, options: .fragmentsAllowed)) ?? Data("null".utf8)
            done(.success(data))
        } else {
            let e = obj["error"] as? [String: Any]
            let code = (e?["code"] as? String) ?? "internal"
            if code == "overloaded" { overloadedSeen = true }
            done(.failure(RpcError(code: code, message: String((e?["message"] as? String ?? "").prefix(512)))))
        }
    }

    private func handleNet(_ id: String, _ obj: [String: Any]) {
        guard let callId = obj["callId"] as? String, let method = obj["method"] as? String, let url = obj["url"] as? String else { return close(4400) }
        guard Self.allowedMethods.contains(method) else { return netErr(id, "unsupported_method", "only GET, POST and HEAD") }
        // The jar says which package a request belongs to; it has to be the package of the call the host knows under that id.
        if let claimed = obj["pkg"] {
            guard let pkg = claimed as? String, Self.isSafePkg(pkg), callPackage[callId] == pkg else { return netErr(id, "blocked", "the request does not belong to that call's package") }
        }
        let body = obj["body"] as? [String: Any]
        let file = body?["file"] as? String
        if let file, !FrameEnvelope.isSafeFileName(file) { return netErr(id, "blocked", "bad body file name") }
        let headers = (obj["headers"] as? [[String]]) ?? []
        let declared = body?["bytes"] as? Int
        if let declared, declared > Self.maxRequestBodyBytes { return netErr(id, "too_large", "request body over 2 MiB") }
        let b64 = body?["b64"] as? String
        if let b64, b64.utf8.count / 4 * 3 > Self.maxInlineBodyBytes { return netErr(id, "too_large", "inline body over 64 KiB; use a file") }
        guard !netInFlight.contains(id) else { return netErr(id, "internal", "duplicate request id") }
        // The jar's own cap of 8 per call is not binding for hostile code: the host keeps its own, so memory and queues stay bounded.
        guard netInFlight.count < Self.maxNetInFlightTotal, netCallOf.values.filter({ $0 == callId }).count < Self.maxNetInFlightPerCall else {
            return netErr(id, "blocked", "too many requests in flight")
        }
        let request = JvmNetRequest(id: id, callId: callId, method: method, url: url, headers: headers, bodyFile: file,
                                    bodyBase64: b64, timeoutMs: min((obj["timeoutMs"] as? Int) ?? Self.maxTimeoutMs, Self.maxTimeoutMs),
                                    bodyBytes: declared)
        netInFlight.insert(id)
        netCallOf[id] = callId
        net(request) { [weak self] outcome in
            // Dropped when the jar aborted the request, the connection closed, or an answer was already sent.
            guard let self, self.releaseNet(id) else { return }
            func keep(_ headers: [[String]]) -> [[String]] {
                headers.filter { h in
                    guard let name = h.first?.lowercased() else { return false }
                    return name != "content-encoding" && name != "content-length"
                }
            }
            switch outcome {
            case let .failure(code, message): self.netErr(id, code, message)
            case let .response(status, headers, finalUrl, bodyFile, bytes):
                var frame: [String: Any] = ["v": 1, "t": "net.response", "id": id, "status": status, "headers": keep(headers), "finalUrl": finalUrl]
                frame["body"] = bodyFile.map { ["file": $0, "bytes": bytes] as [String: Any] } ?? NSNull()
                self.emit(frame)
            case let .inline(status, headers, finalUrl, bodyBase64):
                self.emit(["v": 1, "t": "net.response", "id": id, "status": status, "headers": keep(headers), "finalUrl": finalUrl, "body": ["b64": bodyBase64]])
            }
        }
    }

    private func webErr(_ id: String, _ code: String, _ message: String) {
        emit(["v": 1, "t": "web.err", "id": id, "code": code, "message": message])
    }

    private func closeView(_ viewId: String) {
        guard let v = views.removeValue(forKey: viewId) else { return }
        webOpenedAt[viewId] = nil
        endSolve(viewId)
        _ = coordinator.event(.closedByUser, forCall: v.callId)
        web?.cancel(viewId)
    }

    private func handleWebClose(_ id: String, _ obj: [String: Any]) {
        guard let viewId = obj["viewId"] as? String else { return close(4400) }
        flow(WebFlowLog.closed(view: viewId, known: views[viewId] != nil))
        guard views[viewId] != nil else { return webErr(id, "not_found", "unknown viewId") }
        closeView(viewId)
    }

    private func endSolve(_ viewId: String) {
        guard let callId = solving.removeValue(forKey: viewId) else { return }
        onSolveState?(SolveState(callId: callId, state: .ended))
    }

    private func flow(_ line: @autoclosure () -> String) { if log != nil { log?(line()) } }
    private func msSince(_ start: Double) -> Int { Int(((now() - start) * 1000).rounded()) }

    private func handleWebOpen(_ id: String, _ obj: [String: Any]) {
        guard let callId = obj["callId"] as? String, let url = obj["url"] as? String else { return close(4400) }
        let timeout = min(max((obj["timeoutMs"] as? Int) ?? Self.maxTimeoutMs, 1), Self.maxTimeoutMs)
        let requestedVisible = (obj["visible"] as? Bool) ?? false
        flow(WebFlowLog.opened(call: callId, url: url, hasUserAgent: obj["userAgent"] is String, visible: requestedVisible, timeoutMs: timeout))
        guard let web else {
            flow(WebFlowLog.policyBlocked(reason: "no-web-view"))
            return webErr(id, "unsupported", "no extension web view on this build")
        }
        // The jar names the package of the call too (`pkg`); it has to be the package of the call the host knows under that id.
        if let claimed = obj["pkg"], !((claimed as? String).map { Self.isSafePkg($0) && callPackage[callId] == $0 } ?? false) {
            flow(WebFlowLog.policyBlocked(reason: "package"))
            return webErr(id, "blocked", "web.open does not belong to that call's package")
        }
        // A web view belongs to a call the host itself has in flight: its ids are random, so the jar's code cannot name another one.
        guard pending[callId] != nil else {
            flow(WebFlowLog.policyBlocked(reason: "unknown-call"))
            return webErr(id, "blocked", "web.open must belong to a running call")
        }
        guard let ua = obj["userAgent"] as? String, ExtWebPolicy.userAgentsMatch(webView: ua, http: web.expectedUserAgent),
              ExtWebPolicy.isUsableUserAgent(ua) else {
            flow(WebFlowLog.policyBlocked(reason: "user-agent"))
            return webErr(id, "blocked", "User-Agent must be the host's")
        }
        guard ExtWebPolicy.allowsNavigation(to: url), let host = URL(string: url)?.host?.lowercased() else {
            flow(WebFlowLog.policyBlocked(reason: "url-\(ExtWebPolicy.refusalReason(for: url) ?? "host")"))
            return webErr(id, "blocked", "url not allowed")
        }
        // The host decides what the person sees: the first attempt is always hidden, and a visible view is possible only as a retry
        // after a hidden attempt of the same call failed, and only when the jar asks for it.
        let visible = requestedVisible && coordinator.attempts(forCall: callId) >= 1
        switch coordinator.begin(callId: callId, host: host) {
        case .start: break
        case .refused(let why):
            flow(WebFlowLog.policyBlocked(reason: why == .hostBusy ? "busy" : "attempts"))
            return webErr(id, "busy", "a solve is already running or attempts are used up")
        }
        flow(WebFlowLog.policyAllowed)
        nextView += 1
        let viewId = "v\(nextView)"
        views[viewId] = (callId, host)
        webOpenedAt[viewId] = now()
        let request = WebOpenRequest(viewId: viewId, callId: callId, sourceKey: obj["sourceKey"] as? String, url: url, userAgent: ua,
                                     visible: visible, timeoutMs: timeout, escalateAfter: visible ? nil : ExtWebPolicy.escalationSeconds)
        flow(WebFlowLog.view(id: viewId, visible: visible))
        emit(["v": 1, "t": "web.opened", "id": id, "viewId": viewId])
        solving[viewId] = callId
        onSolveState?(SolveState(callId: callId, state: .started))
        web.open(request) { [weak self] result in self?.webFinished(viewId, request, host, result) }
    }

    private func webFinished(_ viewId: String, _ request: WebOpenRequest, _ host: String, _ result: WebSolveResult) {
        guard let v = views[viewId] else { return } // closed by the jar or its call ended: nothing to report
        let started = webOpenedAt[viewId] ?? now()
        func done(_ ok: Bool, _ code: String?) {
            var f: [String: Any] = ["v": 1, "t": "web.done", "id": viewId, "viewId": viewId, "ok": ok]
            if let code { f["code"] = code }
            webOpenedAt[viewId] = nil
            endSolve(viewId)
            flow(WebFlowLog.done(ok: ok, code: code))
            emit(f)
        }
        switch result {
        case .failed(let code):
            flow(WebFlowLog.result(solved: false, code: code, ms: msSince(started)))
            views[viewId] = nil
            _ = coordinator.event(code == "timeout" ? .timedOut : (code == "aborted" ? .closedByUser : .navigationFailed), forCall: v.callId)
            done(false, code)
        case .solved(let url, let cookies), .passed(let url, let cookies):
            var passed = false
            if case .passed = result { passed = true }
            flow(passed ? WebFlowLog.result(passed: true, ms: msSince(started)) : WebFlowLog.result(solved: true, code: nil, ms: msSince(started)))
            let kept = ExtCookieFilter.filter(cookies, forHost: host)
            let clearance = ExtCookieFilter.hasClearance(kept, forHost: host)
            flow(WebFlowLog.handoff(total: cookies.count, kept: kept.count, clearance: clearance))
            // A solve needs the clearance cookie. A page that simply loaded (nothing was asked of it) needs nothing: with no cookies
            // to hand over the jar's retry can go ahead; with cookies they go to core like any others.
            if passed && kept.isEmpty {
                views[viewId] = nil
                _ = coordinator.event(.loaded(hasClearance: false), forCall: v.callId)
                return done(true, nil)
            }
            guard clearance || passed, let web else {
                views[viewId] = nil
                _ = coordinator.event(.navigationFailed, forCall: v.callId)
                return done(false, "internal")
            }
            let ackStarted = now()
            flow(WebFlowLog.ackWaiting)
            web.afterDelay(Self.solvedAckTimeoutSeconds) { [weak self] in
                guard let self, self.views[viewId] != nil else { return }
                self.flow(WebFlowLog.ackTimeout(ms: self.msSince(ackStarted)))
                self.views[viewId] = nil
                _ = self.coordinator.event(.navigationFailed, forCall: v.callId)
                done(false, "internal")
            }
            web.solved(WebSolved(callId: request.callId, sourceKey: request.sourceKey, url: url, cookies: kept)) { [weak self] in
                guard let self, self.views[viewId] != nil else { return }
                self.flow(WebFlowLog.ackOk(ms: self.msSince(ackStarted)))
                self.views[viewId] = nil
                _ = self.coordinator.event(.loaded(hasClearance: clearance), forCall: v.callId)
                done(true, nil)
            }
        }
    }

    private func netErr(_ id: String, _ code: String, _ message: String) {
        emit(["v": 1, "t": "net.err", "id": id, "code": code, "message": message])
    }

    private func emit(_ obj: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]) else { return }
        if log != nil {
            let type = (obj["t"] as? String) ?? "?", id = (obj["id"] as? String) ?? "?"
            var line = "[JvmServer] -> \(type) id=\(id) bytes=\(data.count)"
            if let ms = elapsedMs(id: id, isRequest: Self.requestTypes.contains(type)) { line += " ms=\(ms)" }
            log?(line)
        }
        send(data)
    }

    private func peekMs(id: String) -> Int? {
        guard let start = marks[id] else { return nil }
        return Int(((now() - start) * 1000).rounded())
    }

    /// Milliseconds since the matching request, or nil when this frame is itself a request (it starts the clock) or has none.
    private func elapsedMs(id: String, isRequest: Bool) -> Int? {
        if isRequest {
            if marks.count > 512 { marks.removeAll() }
            marks[id] = now()
            return nil
        }
        guard let start = marks.removeValue(forKey: id) else { return nil }
        return Int(((now() - start) * 1000).rounded())
    }

    /// One line per frame received: type, id, outcome, code and elapsed time. Never a url, header, body, path or file name.
    private func logReceived(_ frame: FrameEnvelope, _ obj: [String: Any]) {
        guard log != nil else { return }
        let ok = (obj["ok"] as? Bool).map { $0 ? "true" : "false" } ?? "-"
        let code = ((obj["error"] as? [String: Any])?["code"] as? String) ?? (obj["code"] as? String) ?? "-"
        // A progress report is not the answer: it must not end the clock of the load it belongs to.
        let ms = (frame.type == "load.progress" ? peekMs(id: frame.id) : elapsedMs(id: frame.id, isRequest: Self.requestTypes.contains(frame.type))).map(String.init) ?? "-"
        log?("[JvmServer] <- \(frame.type) id=\(frame.id) ok=\(ok) code=\(code) ms=\(ms)")
    }
}

// MARK: Load budget (kept in this file so the Xcode target needs no new file)

/// A report from the jar while it prepares an APK (`load.progress`): the first load converts the extension's code, which
/// takes minutes on a phone.
public struct LoadProgress: Equatable {
    public let id: String
    /// `converting` or `starting`.
    public let step: String
    public let elapsedMs: Int
    public init(id: String, step: String, elapsedMs: Int) { self.id = id; self.step = step; self.elapsedMs = elapsedMs }
}

/// When the host gives up on one `apk.load`. Pure, with the clock passed in, so every rule is tested. Times are seconds on a
/// monotonic clock.
///
/// - Hard deadline: the load's timeout plus a few seconds, from the start. Progress never moves it.
/// - Idle deadline: only once the jar has reported progress (an older jar says nothing until it answers), silence for
///   `idleSeconds` ends the wait.
/// - Time the app was frozen in the background does not count: the work stood still too.
public struct LoadDeadline: Equatable {
    public enum State: Equatable { case running, idleTimeout, hardTimeout }

    public static let minTimeoutMs = 1_000
    public static let maxTimeoutMs = 600_000
    public static let graceSeconds = 5.0
    public static let defaultIdleSeconds = 20.0

    public static func clampedTimeoutMs(_ ms: Int) -> Int { min(max(ms, minTimeoutMs), maxTimeoutMs) }

    private var start: Double
    private var lastProgress: Double?
    private let hardSeconds: Double
    private let idleSeconds: Double

    public init(startedAt: Double, timeoutMs: Int, idleSeconds: Double = LoadDeadline.defaultIdleSeconds) {
        start = startedAt
        hardSeconds = Double(Self.clampedTimeoutMs(timeoutMs)) / 1000 + Self.graceSeconds
        self.idleSeconds = idleSeconds
    }

    public mutating func progress(at now: Double) { lastProgress = now }

    /// The app was frozen for `seconds` and is running again at `now`.
    public mutating func skipSuspended(_ seconds: Double, now: Double) {
        start = min(start + max(seconds, 0), now)
        if lastProgress != nil { lastProgress = now } // the jar's next report is due within seconds of waking
    }

    public func state(at now: Double) -> State {
        if now - start >= hardSeconds { return .hardTimeout }
        if let last = lastProgress, now - last >= idleSeconds { return .idleTimeout }
        return .running
    }
}

// MARK: Challenge solves and the call clock

/// A challenge solve began or ended for a call (`callId` is the jar's id of the call, as the host knows it).
public struct SolveState: Equatable {
    public enum State: Equatable { case started, ended }
    public let callId: String
    public let state: State
    public init(callId: String, state: State) { self.callId = callId; self.state = state }
}

/// The host's deadline for one `rpc.call`: the call's timeout plus a few seconds, counted in time spent working. While a challenge
/// solve runs the clock stands still, for at most `maxSolveSeconds` per solve and for the first `maxSolves` solves of the call: a
/// solve is the person's or the page's time, not the extension's (core pauses its own clock and the jar its own in the same way).
/// Pure, with the clock passed in (seconds on a monotonic clock).
public struct CallDeadline: Equatable {
    public static let maxSolves = 2
    public static let maxSolveSeconds = 120.0
    public static let graceSeconds = 5.0

    private let start: Double
    private let budget: Double
    private var paused = 0.0
    private var counted = 0
    private var running: Double?
    private var active = false

    public init(startedAt: Double, timeoutMs: Int) {
        start = startedAt
        budget = Double(min(max(timeoutMs, 1), HostFrameHandler.maxTimeoutMs)) / 1000 + Self.graceSeconds
    }

    public mutating func solveStarted(at now: Double) {
        guard !active else { return }
        active = true
        if counted < Self.maxSolves {
            counted += 1
            running = now
        }
    }

    public mutating func solveEnded(at now: Double) {
        guard active else { return }
        active = false
        if let r = running { paused += min(max(now - r, 0), Self.maxSolveSeconds) }
        running = nil
    }

    public func expired(at now: Double) -> Bool {
        let current = running.map { min(max(now - $0, 0), Self.maxSolveSeconds) } ?? 0
        return (now - start) - (paused + current) >= budget
    }
}

