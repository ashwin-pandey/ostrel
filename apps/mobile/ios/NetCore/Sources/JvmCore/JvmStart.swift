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
