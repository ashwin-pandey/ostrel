import Foundation

/// Creates the JVM. The production implementation (JNI_CreateJavaVM and EmbeddedBridge.start, in Objective-C) is
/// registered at launch by the native shim; it is not part of the package so the plugin compiles without the runtime.
/// Called on a dedicated thread with a 16 MB stack. Returns the bridge to call `start(port:dataDir:token:)` on.
public protocol JvmHostLauncher {
    func createVM(options: JvmLaunchOptions) throws -> JvmBridge
}

public enum JvmLauncherRegistry {
    public static var launcher: JvmHostLauncher?
}

/// Where the VM keeps its files. One base folder directly in Library with a name that has no space: the launch options
/// refuse any path containing whitespace (it could add a class path entry or a second option), and "Application Support"
/// has a space. The folder for core's own files (`Application Support/ostrel`) is a different thing and stays where it is.
public struct JvmPaths: Equatable {
    public static let baseName = "ostrel-jvm"
    public let base: URL
    public let tmp: URL
    public let home: URL
    public let data: URL
    /// The jar's shared folder: it derives `<dataDir>/jvm-io` from the data directory it is started with.
    public let io: URL

    public init(library: URL) {
        base = library.appendingPathComponent(Self.baseName, isDirectory: true)
        tmp = base.appendingPathComponent("tmp", isDirectory: true)
        home = base.appendingPathComponent("home", isDirectory: true)
        data = base.appendingPathComponent("data", isDirectory: true)
        io = data.appendingPathComponent("jvm-io", isDirectory: true)
    }

    public var directories: [URL] { [base, tmp, home, data] }
}

/// Why a start failed. Shown in the status (`detail`), logged and put on the error of the start call, so a failed start is
/// never silent. Messages are short and plain: no paths, no secrets, no control characters.
public enum JvmStartReason: Error, Equatable {
    case noLauncher
    case runtimeNotEmbedded
    case noResourcePath
    case invalidLaunchPaths
    case tokenUnavailable
    case vmCreateFailed(String)
    case bridgeStartFailed(String)
    case upgradeFailed(String)
    case noReady
    case connectionLost

    public var message: String {
        switch self {
        case .noLauncher: return "The extension runtime is not registered in this build."
        case .runtimeNotEmbedded: return "This build has no extension runtime."
        case .noResourcePath: return "The app bundle location could not be read."
        case .invalidLaunchPaths: return "The runtime folders could not be prepared (invalid launch paths)."
        case .tokenUnavailable: return "A secure launch token could not be created."
        case .vmCreateFailed(let m): return "The Java VM could not be created: " + Self.clean(m)
        case .bridgeStartFailed(let m): return "The extension server could not be started: " + Self.clean(m)
        case .upgradeFailed(let m): return "The extension server did not accept the connection: " + Self.clean(m)
        case .noReady: return "The extension server did not become ready in time."
        case .connectionLost: return "The connection to the extension server was lost while starting."
        }
    }

    /// Keeps what a person can use: control characters become spaces, file paths and long token-like runs are replaced,
    /// and the length is capped.
    static func clean(_ raw: String) -> String {
        var s = String(String.UnicodeScalarView(raw.unicodeScalars.map { $0.value < 0x20 || $0.value == 0x7F ? " " : $0 }))
        s = s.replacingOccurrences(of: "/[^\\s/]+(/[^\\s/]+)+", with: "[path]", options: .regularExpression)
        s = s.replacingOccurrences(of: "[A-Za-z0-9+_=-]{32,}", with: "[redacted]", options: .regularExpression)
        s = s.split(whereSeparator: { $0 == " " }).joined(separator: " ")
        if s.isEmpty { return "no details" }
        return s.count > 160 ? String(s.prefix(160)) : s
    }
}

public struct JvmPreparedLaunch {
    public let options: JvmLaunchOptions
    public let dataDir: String
    public let paths: JvmPaths
    public let token: LaunchToken
}

/// The launch sequence without the platform parts, so every way it can fail is tested with a fake launcher.
public enum JvmStarter {
    /// Checks what a launch needs, prepares the folders (no leftovers in the shared folder), and builds the launch options.
    public static func prepare(
        launcher: JvmHostLauncher?, runtimeEmbedded: Bool, library: URL, resourcePath: String?, heapMB: Int,
        random: (Int) -> [UInt8]? = LaunchToken.systemRandom
    ) -> Result<JvmPreparedLaunch, JvmStartReason> {
        guard launcher != nil else { return .failure(.noLauncher) }
        guard runtimeEmbedded else { return .failure(.runtimeNotEmbedded) }
        guard let resources = resourcePath else { return .failure(.noResourcePath) }
        guard let token = LaunchToken.generate(random: random) else { return .failure(.tokenUnavailable) }
        let paths = JvmPaths(library: library)
        let fm = FileManager.default
        do {
            for d in paths.directories + [paths.io] { try fm.createDirectory(at: d, withIntermediateDirectories: true) }
        } catch { return .failure(.invalidLaunchPaths) }
        var base = paths.base
        var values = URLResourceValues()
        values.isExcludedFromBackup = true // the VM's files can be made again
        try? base.setResourceValues(values)
        guard let options = JvmLaunchOptions.validated(
            resourcePath: resources, runtimeLibPath: resources + "/Frameworks/OpenJDKRuntime.framework/lib",
            tmpDir: paths.tmp.path, homeDir: paths.home.path, maxHeapMB: heapMB) else { return .failure(JvmStartReason.invalidLaunchPaths) }
        JvmIoFolder.reap(root: paths.io) // leftovers of a previous launch (protocol section 5)
        return .success(JvmPreparedLaunch(options: options, dataDir: paths.data.path, paths: paths, token: token))
    }

    /// Creates the VM and starts the jar's server. Runs on the VM thread. Returns the bound port.
    public static func bringUp(_ p: JvmPreparedLaunch, launcher: JvmHostLauncher) -> Result<Int, JvmStartReason> {
        let bridge: JvmBridge
        do { bridge = try launcher.createVM(options: p.options) } catch { return .failure(JvmStartReason.vmCreateFailed(describe(error))) }
        do { return .success(try bridge.start(port: 0, dataDir: p.dataDir, token: p.token.value)) } catch { return .failure(JvmStartReason.bridgeStartFailed(describe(error))) }
    }

    static func describe(_ error: Error) -> String {
        if case JvmBridgeError.startFailed(let m) = error { return m }
        return (error as? LocalizedError)?.errorDescription ?? String(describing: error)
    }
}

/// Keeps a log line fit to leave the device in a bug report: no addresses, file paths, token-like runs or control characters,
/// one line, short. Host names appear only as a registrable domain (see `domain(of:)`).
public enum LogScrub {
    public static let maxLineLength = 200

    public static func scrub(_ text: String) -> String {
        var s = String(String.UnicodeScalarView(text.unicodeScalars.map { $0.value < 0x20 || $0.value == 0x7F ? " " : $0 }))
        s = s.replacingOccurrences(of: "\\b[a-z][a-z0-9+.-]*://\\S+", with: "", options: [.regularExpression, .caseInsensitive])
        s = s.replacingOccurrences(of: "(^|\\s)/\\S*", with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(of: "[A-Za-z0-9+_=-]{24,}", with: "", options: .regularExpression)
        s = s.split(whereSeparator: { $0 == " " }).joined(separator: " ")
        return s.count > maxLineLength ? String(s.prefix(maxLineLength)) : s
    }

    /// "www.example.invalid" becomes "example.invalid" (three labels for a two-letter country code under a short second level,
    /// as in "example.co.uk"), lower case, at most 40 characters. `-` for anything that is not a plain host name.
    public static func domain(of host: String?) -> String {
        guard let host = host?.lowercased(), !host.isEmpty, host.range(of: "^[a-z0-9.-]+$", options: .regularExpression) != nil else { return "-" }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        guard labels.count >= 2, labels.allSatisfy({ !$0.isEmpty }), let last = labels.last, !last.allSatisfy({ $0.isNumber }) else { return "-" }
        let keep = last.count == 2 && labels.count >= 3 && labels[labels.count - 2].count <= 3 ? 3 : 2
        let domain = labels.suffix(keep).joined(separator: ".")
        return domain.count > 40 ? String(domain.prefix(40)) : domain
    }
}

/// The diagnostics file (`jvm.log`, with `jvm.log.1` as the previous generation): one scrubbed line per event, capped by rotation,
/// excluded from backup. Safe to call from any thread; never throws and never crashes the app when the disk says no.
public final class JvmLogFile {
    public static let defaultMaxBytes = 256 * 1024
    private let directory: URL
    private let maxBytes: Int
    private let now: () -> Date
    private let lock = NSLock()
    private var size = 0
    private var usable = false
    private let stamp: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        f.timeZone = TimeZone(identifier: "UTC")
        return f
    }()

    private var current: URL { directory.appendingPathComponent("jvm.log") }
    private var previous: URL { directory.appendingPathComponent("jvm.log.1") }

    public init(directory: URL, maxBytes: Int = JvmLogFile.defaultMaxBytes, now: @escaping () -> Date = Date.init) {
        self.directory = directory; self.maxBytes = maxBytes; self.now = now
        let fm = FileManager.default
        do {
            try fm.createDirectory(at: directory, withIntermediateDirectories: true)
            var dir = directory
            var values = URLResourceValues()
            values.isExcludedFromBackup = true // diagnostics are not data to keep
            try? dir.setResourceValues(values)
            if !fm.fileExists(atPath: current.path) { guard fm.createFile(atPath: current.path, contents: nil) else { return } }
            size = (try? fm.attributesOfItem(atPath: current.path)[.size] as? Int) ?? 0
            usable = true
        } catch { usable = false }
    }

    public func append(level: String, _ text: String) {
        lock.lock(); defer { lock.unlock() }
        guard usable else { return }
        let line = "\(stamp.string(from: now())) \(level.prefix(1)) \(LogScrub.scrub(text))\n"
        let data = Data(line.utf8)
        let fm = FileManager.default
        if size + data.count > maxBytes {
            try? fm.removeItem(at: previous)
            try? fm.moveItem(at: current, to: previous)
            guard fm.createFile(atPath: current.path, contents: nil) else { usable = false; return }
            size = 0
        }
        guard let handle = try? FileHandle(forWritingTo: current) else { return }
        defer { try? handle.close() }
        _ = try? handle.seekToEnd()
        do { try handle.write(contentsOf: data); size += data.count } catch { return }
    }

    /// The newest lines, oldest first, reaching back into the previous generation when needed.
    public func lines(last count: Int) -> [String] {
        lock.lock(); defer { lock.unlock() }
        guard usable else { return [] }
        func read(_ url: URL) -> [String] {
            guard let text = try? String(contentsOf: url, encoding: .utf8) else { return [] }
            return text.split(separator: "\n", omittingEmptySubsequences: true).map(String.init)
        }
        return Array((read(previous) + read(current)).suffix(max(count, 0)))
    }
}


// MARK: Encrypted export, step by step (database encryption, D9)

/// What one SQLite call did: its (extended) result code (0 is success) and the message SQLite gave.
public struct SqlOutcome: Equatable {
    public let code: Int32
    public let message: String
    public init(code: Int32, message: String) { self.code = code; self.message = message }
    public var ok: Bool { code == 0 }
}

public struct DbExportStep {
    public let name: String
    public let run: () -> SqlOutcome
    public init(name: String, run: @escaping () -> SqlOutcome) { self.name = name; self.run = run }
}

/// The step that failed, with the SQLite code and message (scrubbed: SQLite messages carry no data, but a path or the key must
/// never reach a log or a bug report).
public struct DbExportFailure: Equatable, Error {
    public let step: String
    public let code: Int32
    public let message: String
    public init(step: String, code: Int32, message: String) {
        self.step = step; self.code = code
        self.message = String(LogScrub.scrub(message).prefix(160))
    }
    public var text: String { "the export failed at \(step) (code \(code)): \(message)" }
}

public enum DbExportRunner {
    /// `cipher_version` proves the code runs on SQLCipher and not on the system's SQLite (which has neither `ATTACH ... KEY` nor
    /// `sqlcipher_export`); then open the plain database, attach the encrypted copy with the key, export into it, give it the
    /// plain database's `user_version`, and detach.
    public static let stepNames = ["cipher_version", "open", "attach", "export", "user_version", "detach"]

    /// Runs the steps in order and stops at the first failure. Every step leaves one line (never the SQL, which holds the key).
    public static func run(_ steps: [DbExportStep], log: (String) -> Void) -> DbExportFailure? {
        for step in steps {
            let outcome = step.run()
            if outcome.ok {
                log("[DbCrypto] export step=\(step.name) ok")
                continue
            }
            let failure = DbExportFailure(step: step.name, code: outcome.code, message: outcome.message)
            log("[DbCrypto] export step=\(step.name) failed code=\(failure.code) message=\(failure.message)")
            return failure
        }
        return nil
    }

    public static func cipherVersionLine(_ version: String?) -> String {
        guard let version, !version.isEmpty else { return "[DbCrypto] cipher_version=none (this is not SQLCipher)" }
        return "[DbCrypto] cipher_version=\(LogScrub.scrub(version))"
    }
}
