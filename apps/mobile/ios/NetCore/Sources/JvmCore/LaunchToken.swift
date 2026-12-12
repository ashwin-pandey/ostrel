import Foundation
#if canImport(CryptoKit)
import CryptoKit
#endif
#if canImport(Security)
import Security
#endif

/// The per-launch secret that authenticates the host to the loopback server. 256 random bits, lower-case hex, kept in
/// memory only: never written to the database, the keychain or the command line, never handed to JavaScript, and never
/// printed (every description is redacted).
public struct LaunchToken: CustomStringConvertible, CustomDebugStringConvertible {
    public static let byteCount = 32

    public let value: String

    /// SHA-256 of the token's text (its UTF-8 bytes) as lower-case hex. The host sends this hash, never the secret, when it first
    /// connects; the jar keeps only the hash and accepts a later connection only from whoever knows the secret.
    public var sha256Hex: String {
        #if canImport(CryptoKit)
        return SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
        #else
        return ""
        #endif
    }

    init(value: String) { self.value = value }

    /// Returns nil when the random source fails or returns the wrong number of bytes; the caller must not start the JVM then.
    public static func generate(random: (Int) -> [UInt8]? = LaunchToken.systemRandom) -> LaunchToken? {
        guard let bytes = random(byteCount), bytes.count == byteCount else { return nil }
        return LaunchToken(value: bytes.map { String(format: "%02x", $0) }.joined())
    }

    /// Never fails in practice; the non-optional form for callers that treat failure as fatal.
    public static func generate() -> LaunchToken {
        guard let token = generate(random: LaunchToken.systemRandom) else { fatalError("no secure random source") }
        return token
    }

    public static func systemRandom(_ count: Int) -> [UInt8]? {
        var bytes = [UInt8](repeating: 0, count: count)
        #if canImport(Security)
        guard SecRandomCopyBytes(kSecRandomDefault, count, &bytes) == errSecSuccess else { return nil }
        #else
        guard let handle = FileHandle(forReadingAtPath: "/dev/urandom"), let data = try? handle.read(upToCount: count), data.count == count else { return nil }
        bytes = [UInt8](data)
        #endif
        return bytes
    }

    /// Constant-time comparison: the time taken does not depend on where the first difference is.
    public func matches(_ candidate: String) -> Bool {
        let a = Array(value.utf8), b = Array(candidate.utf8)
        var diff = a.count ^ b.count
        for i in 0..<max(a.count, b.count) {
            diff |= Int(i < a.count ? a[i] : 0) ^ Int(i < b.count ? b[i] : 0)
        }
        return diff == 0
    }

    public var description: String { "LaunchToken(redacted)" }
    public var debugDescription: String { "LaunchToken(redacted)" }
}
