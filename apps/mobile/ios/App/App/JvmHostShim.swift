import Foundation

/// Production `JvmHostLauncher`: creates the JVM through the Objective-C shim (OstrelJvmShim) and hands back a bridge
/// that calls `EmbeddedBridge.start(int, String, String)`. Registered once at launch (MainViewController). Needs a
/// device and the runtime framework embedded by the "Embed JVM runtime" build phase; without them `createVM` throws
/// and the plugin reports the JVM as unavailable. Not unit-testable on the Mac.
struct OstrelJvmHostLauncher: JvmHostLauncher {
    /// Where the build phase put the runtime framework executable.
    static func runtimeBinaryPath() -> String? {
        let path = (Bundle.main.privateFrameworksPath ?? "") + "/OpenJDKRuntime.framework/OpenJDKRuntime"
        return FileManager.default.fileExists(atPath: path) ? path : nil
    }

    func createVM(options: JvmLaunchOptions) throws -> JvmBridge {
        guard OstrelJvmShimIsReal() else { throw JvmBridgeError.startFailed("built without the JVM runtime") }
        guard let binary = Self.runtimeBinaryPath() else { throw JvmBridgeError.startFailed("runtime framework not embedded") }
        var cStrings = options.jvmArguments.map { strdup($0) }
        defer { cStrings.forEach { free($0) } }
        var err = [CChar](repeating: 0, count: 256)
        let rc: Int32 = cStrings.withUnsafeMutableBufferPointer { buf in
            let ptrs: [UnsafePointer<CChar>?] = buf.map { UnsafePointer($0) }
            return ptrs.withUnsafeBufferPointer { p in
                binary.withCString { OstrelJvmCreate($0, p.baseAddress!, Int32(p.count), &err, Int32(err.count)) }
            }
        }
        guard rc == 0 else { throw JvmBridgeError.startFailed(String(cString: err)) }
        return OstrelJvmBridge()
    }
}

struct OstrelJvmBridge: JvmBridge {
    func start(port: Int, dataDir: String, token: String) throws -> Int {
        var err = [CChar](repeating: 0, count: 256)
        let rc = OstrelJvmBridgeStart(Int32(port), dataDir, token, &err, Int32(err.count))
        guard rc >= 0 else { throw JvmBridgeError.startFailed(String(cString: err)) }
        return Int(rc)
    }
}
