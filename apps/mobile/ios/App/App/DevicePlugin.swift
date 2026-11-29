import Foundation
import Capacitor

/// File helpers the web layer cannot do safely itself: atomic replace, reading only the head of a file, free space,
/// backup exclusion and launch arguments. Every path is relative to the storage root (`Library/Application Support/ostrel`);
/// anything that leaves the root rejects with the code `PATH_ESCAPE`, a missing file with `NOT_FOUND`.
@objc(DevicePlugin)
public class DevicePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "DevicePlugin"
    public let jsName = "Device"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "freeBytes", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "replace", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readHead", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "excludeFromBackup", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "launchArgs", returnType: CAPPluginReturnPromise),
    ]

    /// The most `readHead` will return: it is for checking a file's type, not for reading files.
    static let maxHeadBytes = 1 << 20

    static var root: URL {
        FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Application Support", isDirectory: true)
            .appendingPathComponent("ostrel", isDirectory: true)
    }

    /// The same rules as `normalizePath` in apps/mobile/src/adapters/files.ts. Returns nil for a path that escapes the
    /// root (absolute, backslash, NUL, climbing above it, or a symlink that points outside) and for the root itself.
    static func resolve(_ relative: String) -> URL? {
        if relative.hasPrefix("/") || relative.contains("\\") || relative.contains("\0") { return nil }
        var parts: [String] = []
        for part in relative.split(separator: "/", omittingEmptySubsequences: false) {
            if part.isEmpty || part == "." { continue }
            if part == ".." {
                if parts.isEmpty { return nil }
                parts.removeLast()
            } else {
                parts.append(String(part))
            }
        }
        if parts.isEmpty { return nil }
        var url = root
        for part in parts { url.appendPathComponent(part) }
        let base = root.resolvingSymlinksInPath().path
        let real = url.resolvingSymlinksInPath().path
        guard real == base || real.hasPrefix(base + "/") else { return nil }
        return url
    }

    private func path(_ call: CAPPluginCall, _ key: String) -> URL? {
        guard let value = call.getString(key) else {
            call.reject("\(key) is required")
            return nil
        }
        guard let url = Self.resolve(value) else {
            call.reject("path escapes the storage root: \(value)", "PATH_ESCAPE")
            return nil
        }
        return url
    }

    @objc func freeBytes(_ call: CAPPluginCall) {
        do {
            let values = try Self.root.deletingLastPathComponent().resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
            guard let bytes = values.volumeAvailableCapacityForImportantUsage else { return call.reject("free space is not available") }
            call.resolve(["bytes": bytes])
        } catch {
            call.reject("free space failed: \(error.localizedDescription)")
        }
    }

    @objc func replace(_ call: CAPPluginCall) {
        guard let from = path(call, "from"), let to = path(call, "to") else { return }
        let fm = FileManager.default
        guard fm.fileExists(atPath: from.path) else { return call.reject("source does not exist", "NOT_FOUND") }
        do {
            try fm.createDirectory(at: to.deletingLastPathComponent(), withIntermediateDirectories: true)
            if fm.fileExists(atPath: to.path) {
                _ = try fm.replaceItemAt(to, withItemAt: from)
            } else {
                try fm.moveItem(at: from, to: to)
            }
            call.resolve()
        } catch {
            if StorageError.isOutOfSpace(error) { return call.reject("the device storage is full", "STORAGE_FULL") }
            call.reject("replace failed: \(error.localizedDescription)")
        }
    }

    @objc func readHead(_ call: CAPPluginCall) {
        guard let url = path(call, "path") else { return }
        guard let count = call.getInt("bytes"), count >= 1, count <= Self.maxHeadBytes else {
            return call.reject("bytes must be from 1 to \(Self.maxHeadBytes)")
        }
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir), !isDir.boolValue else {
            return call.reject("file does not exist", "NOT_FOUND")
        }
        do {
            let handle = try FileHandle(forReadingFrom: url)
            defer { try? handle.close() }
            let data = try handle.read(upToCount: count) ?? Data()
            call.resolve(["dataBase64": data.base64EncodedString()])
        } catch {
            call.reject("read failed: \(error.localizedDescription)")
        }
    }

    @objc func excludeFromBackup(_ call: CAPPluginCall) {
        guard var url = path(call, "path") else { return }
        guard FileManager.default.fileExists(atPath: url.path) else { return call.reject("path does not exist", "NOT_FOUND") }
        do {
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try url.setResourceValues(values)
            call.resolve()
        } catch {
            call.reject("excluding from backup failed: \(error.localizedDescription)")
        }
    }

    @objc func launchArgs(_ call: CAPPluginCall) {
        #if DEBUG
        call.resolve(["args": Array(ProcessInfo.processInfo.arguments.dropFirst())])
        #else
        call.resolve(["args": [String]()])
        #endif
    }
}
