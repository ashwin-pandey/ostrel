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
}

public enum NetOutcome {
    case response(status: Int, headers: [[String]], finalUrl: String, bodyFile: String?, bytes: Int)
    case failure(code: String, message: String)
}

/// The host's side of docs/JVM_LOOPBACK_PROTOCOL.md: handshake, RPC bookkeeping, and answering the jar's network
/// requests through an injected gateway handler. It owns no socket and no timers; the plugin feeds it frames and
/// supplies `send`, `close` and `net`. Not thread-safe by itself: the plugin calls it on one serial queue.
public final class HostFrameHandler {
    public static let maxTimeoutMs = 120_000
    public static let allowedMethods: Set<String> = ["GET", "POST", "HEAD"]

    private let send: (Data) -> Void
    private let close: (Int) -> Void
    private let net: (JvmNetRequest, @escaping (NetOutcome) -> Void) -> Void
    private var pending: [String: (Result<Data, RpcError>) -> Void] = [:]
    private var nextId = 0

    public private(set) var isReady = false
    public private(set) var maxCalls = 4
    public private(set) var libs: [Int] = []
    public private(set) var overloadedSeen = false
    public func clearOverloaded() { overloadedSeen = false }
    public private(set) var lastStatus: [String: Any]?

    public init(send: @escaping (Data) -> Void, close: @escaping (Int) -> Void,
                net: @escaping (JvmNetRequest, @escaping (NetOutcome) -> Void) -> Void) {
        self.send = send
        self.close = close
        self.net = net
    }

    /// The jar replies to `hello` with `ready`; the host waits for it before sending anything else.
    public static func hostDeadlineMs(forJarTimeoutMs jar: Int) -> Int { jar + 5_000 }

    public func start() {
        emit(["v": 1, "t": "hello", "id": "hello", "host": "ostrel-ios", "caps": ["net"]])
    }

    @discardableResult
    public func call(pkg: String, sourceKey: String? = nil, method: String, args: [Any], timeoutMs: Int,
                     completion: @escaping (Result<Data, RpcError>) -> Void) -> String? {
        guard isReady else { completion(.failure(RpcError(code: "internal", message: "jar not ready"))); return nil }
        guard timeoutMs > 0, timeoutMs <= Self.maxTimeoutMs else {
            completion(.failure(RpcError(code: "bad_request", message: "timeoutMs out of range"))); return nil
        }
        nextId += 1
        let id = "c\(nextId)"
        pending[id] = completion
        var frame: [String: Any] = ["v": 1, "t": "rpc.call", "id": id, "pkg": pkg, "method": method, "args": args, "timeoutMs": timeoutMs]
        if let sourceKey { frame["sourceKey"] = sourceKey }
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
        let all = pending
        pending = [:]
        for (_, done) in all { done(.failure(RpcError(code: "internal", message: "connection closed"))) }
    }

    public func receive(_ data: Data) {
        switch FrameEnvelope.parse(data) {
        case .failure(.tooLarge): close(4413)
        case .failure: close(4400)
        case .success(let frame): handle(frame)
        }
    }

    private func handle(_ frame: FrameEnvelope) {
        guard let obj = (try? JSONSerialization.jsonObject(with: frame.data)) as? [String: Any] else { return close(4400) }
        if !isReady {
            guard frame.type == "ready" else { return close(4400) }
            isReady = true
            maxCalls = (obj["maxCalls"] as? Int) ?? 4
            libs = (obj["libs"] as? [Int]) ?? []
            return
        }
        switch frame.type {
        case "ping": emit(["v": 1, "t": "pong", "id": frame.id])
        case "pong", "ready": break
        case "status": lastStatus = obj
        case "rpc.result": finish(frame.id, obj)
        case "net.request": handleNet(frame.id, obj)
        default: emit(["v": 1, "t": "err", "id": frame.id, "code": "unsupported", "message": "unknown frame type"])
        }
    }

    private func finish(_ id: String, _ obj: [String: Any]) {
        guard let done = pending.removeValue(forKey: id) else { return }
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
        let body = obj["body"] as? [String: Any]
        let file = body?["file"] as? String
        if let file, !FrameEnvelope.isSafeFileName(file) { return netErr(id, "blocked", "bad body file name") }
        let headers = (obj["headers"] as? [[String]]) ?? []
        let request = JvmNetRequest(id: id, callId: callId, method: method, url: url, headers: headers, bodyFile: file,
                                 bodyBase64: body?["b64"] as? String, timeoutMs: min((obj["timeoutMs"] as? Int) ?? Self.maxTimeoutMs, Self.maxTimeoutMs))
        var answered = false
        net(request) { [weak self] outcome in
            guard let self, !answered else { return }
            answered = true
            switch outcome {
            case let .failure(code, message): self.netErr(id, code, message)
            case let .response(status, headers, finalUrl, bodyFile, bytes):
                let kept = headers.filter { h in
                    guard let name = h.first?.lowercased() else { return false }
                    return name != "content-encoding" && name != "content-length"
                }
                var frame: [String: Any] = ["v": 1, "t": "net.response", "id": id, "status": status, "headers": kept, "finalUrl": finalUrl]
                frame["body"] = bodyFile.map { ["file": $0, "bytes": bytes] as [String: Any] } ?? NSNull()
                self.emit(frame)
            }
        }
    }

    private func netErr(_ id: String, _ code: String, _ message: String) {
        emit(["v": 1, "t": "net.err", "id": id, "code": code, "message": message])
    }

    private func emit(_ obj: [String: Any]) {
        if let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]) { send(data) }
    }
}
