import Foundation

public enum FrameError: Error, Equatable {
    case tooLarge
    case malformed
    case badVersion
}

/// The common header of every frame (docs/JVM_LOOPBACK_PROTOCOL.md section 2). Payload fields are read by the frame
/// handlers from `data`, after the header has passed.
public struct FrameEnvelope: Equatable {
    public static let version = 1
    public static let maxBytes = 1 << 20

    public let type: String
    public let id: String
    public let data: Data

    public static func parse(_ data: Data) -> Result<FrameEnvelope, FrameError> {
        if data.count > maxBytes { return .failure(.tooLarge) }
        guard let object = try? JSONSerialization.jsonObject(with: data), let dict = object as? [String: Any] else { return .failure(.malformed) }
        guard let v = dict["v"] as? NSNumber, !(dict["v"] is String), v.intValue == version else { return .failure(.badVersion) }
        guard let t = dict["t"] as? String, !t.isEmpty, t.count <= 64, let id = dict["id"] as? String, isSafeId(id) else { return .failure(.malformed) }
        return .success(FrameEnvelope(type: t, id: id, data: data))
    }

    static func isSafeId(_ id: String) -> Bool {
        !id.isEmpty && id.utf8.count <= 128 && id.utf8.allSatisfy { isAlnum($0) || $0 == 0x5F || $0 == 0x2D }
    }

    /// A file name for the shared io folder: a plain name, never a path.
    public static func isSafeFileName(_ name: String) -> Bool {
        guard !name.isEmpty, name.utf8.count <= 64, name != ".", name != ".." else { return false }
        return name.utf8.allSatisfy { isAlnum($0) || $0 == 0x5F || $0 == 0x2D || $0 == 0x2E }
    }

    private static func isAlnum(_ b: UInt8) -> Bool { (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5A) || (b >= 0x61 && b <= 0x7A) }
}
