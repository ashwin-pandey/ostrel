import Foundation

public enum JvmIoError: Error, Equatable { case unsafeName, notFound, tooLarge, writeFailed }

/// The shared `jvm-io` folder (docs/JVM_LOOPBACK_PROTOCOL.md section 5). Frames carry file names, never paths; every
/// name is resolved under the root and refused if it would leave it (symlinks included).
public enum JvmIoFolder {
    static func resolve(_ name: String, root: URL) throws -> URL {
        guard FrameEnvelope.isSafeFileName(name) else { throw JvmIoError.unsafeName }
        let url = root.appendingPathComponent(name)
        let base = root.resolvingSymlinksInPath().path
        let real = url.resolvingSymlinksInPath().path
        guard real.hasPrefix(base + "/") else { throw JvmIoError.unsafeName }
        return url
    }

    public static func read(name: String, root: URL, maxBytes: Int) throws -> Data {
        let url = try resolve(name, root: root)
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path), let size = attrs[.size] as? Int else { throw JvmIoError.notFound }
        guard size <= maxBytes else { throw JvmIoError.tooLarge }
        guard let data = try? Data(contentsOf: url) else { throw JvmIoError.notFound }
        return data
    }

    /// Writes a new file under a fresh random safe name and returns the name. The reader deletes it after use.
    public static func write(_ data: Data, root: URL) throws -> String {
        let name = "r" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased() + ".bin"
        do { try data.write(to: root.appendingPathComponent(name), options: .atomic) } catch { throw JvmIoError.writeFailed }
        return name
    }

    /// Copies a file into the folder under a fresh safe name and returns that name. Nothing is left behind on failure.
    public static func copyIn(from source: URL, root: URL, maxBytes: Int) throws -> String {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: source.path), let size = attrs[.size] as? Int else { throw JvmIoError.notFound }
        guard size <= maxBytes else { throw JvmIoError.tooLarge }
        let name = "r" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased() + ".apk"
        let target = root.appendingPathComponent(name)
        do { try FileManager.default.copyItem(at: source, to: target) } catch {
            try? FileManager.default.removeItem(at: target)
            throw JvmIoError.writeFailed
        }
        return name
    }

    /// Moves a named file out of the folder to `destination` (parent folders are created). An existing destination is never
    /// replaced. The caller has already resolved `destination` under the storage root.
    public static func move(name: String, root: URL, to destination: URL) throws {
        let url = try resolve(name, root: root)
        let fm = FileManager.default
        guard fm.fileExists(atPath: url.path) else { throw JvmIoError.notFound }
        do {
            try fm.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
            try fm.moveItem(at: url, to: destination)
        } catch { throw JvmIoError.writeFailed }
    }

    /// Deletes one named file; a name that is not plain is ignored.
    public static func remove(name: String, root: URL) {
        guard let url = try? resolve(name, root: root) else { return }
        try? FileManager.default.removeItem(at: url)
    }

    /// Removes everything in the folder (start of a launch, after a crash).
    public static func reap(root: URL) {
        let fm = FileManager.default
        for f in (try? fm.contentsOfDirectory(atPath: root.path)) ?? [] { try? fm.removeItem(at: root.appendingPathComponent(f)) }
    }
}
