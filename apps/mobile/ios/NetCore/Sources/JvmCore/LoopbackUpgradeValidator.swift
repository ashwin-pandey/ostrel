import Foundation

public enum LoopbackUpgradeResult: Equatable {
    case accept
    case reject(Int)
}

/// Decides whether a WebSocket upgrade to the loopback server may proceed (docs/JVM_LOOPBACK_PROTOCOL.md section 1).
/// The server side is the jar; this is the host's reference implementation, used by the fake bridge in tests and to
/// pin the rules the jar must follow. Order: path (404), upgrade (426), Origin and Host (403), token (401).
public struct LoopbackUpgradeValidator {
    public static let path = "/host"

    private let port: Int
    private let token: LaunchToken

    public init(port: Int, token: LaunchToken) {
        self.port = port
        self.token = token
    }

    public func validate(path: String, headers: [String: String], isUpgrade: Bool) -> LoopbackUpgradeResult {
        guard path == Self.path else { return .reject(404) }
        guard isUpgrade else { return .reject(426) }
        let h = Dictionary(headers.map { ($0.key.lowercased(), $0.value) }, uniquingKeysWith: { first, _ in first })
        if h["origin"] != nil { return .reject(403) }
        guard h["host"] == "127.0.0.1:\(port)" else { return .reject(403) }
        guard let auth = h["authorization"], auth.hasPrefix("Bearer "), token.matches(String(auth.dropFirst("Bearer ".count))) else {
            return .reject(401)
        }
        return .accept
    }
}
