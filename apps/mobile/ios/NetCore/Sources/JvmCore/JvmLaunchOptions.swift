import Foundation

/// What the host passes to `JNI_CreateJavaVM`. Pure value logic so it can be tested on the Mac. Paths come from the app
/// bundle and the app container only; the token and the port are never part of the command line, because the process
/// arguments are readable by other processes. They are exchanged over the started server's entry point instead.
public struct JvmLaunchOptions: Equatable {
    public static let minHeapMB = 128
    public static let maxHeapMB = 1024
    public static let defaultHeapMB = 512

    public let resourcePath: String
    public let runtimeLibPath: String
    public let tmpDir: String
    public let homeDir: String
    public let maxHeapMB: Int

    public init(resourcePath: String, runtimeLibPath: String, tmpDir: String, homeDir: String, maxHeapMB: Int) {
        self.resourcePath = resourcePath
        self.runtimeLibPath = runtimeLibPath
        self.tmpDir = tmpDir
        self.homeDir = homeDir
        self.maxHeapMB = min(max(maxHeapMB, Self.minHeapMB), Self.maxHeapMB)
    }

    /// The heap limit from the stored setting (nil when never set), clamped to the allowed range.
    public static func resolveHeap(stored: Int?) -> Int {
        min(max(stored ?? defaultHeapMB, minHeapMB), maxHeapMB)
    }

    /// Nil when a path is not absolute or contains a character that could add a class path entry or a second option
    /// (whitespace, control characters, the class path separator).
    public static func validated(resourcePath: String, runtimeLibPath: String, tmpDir: String, homeDir: String, maxHeapMB: Int) -> JvmLaunchOptions? {
        for path in [resourcePath, runtimeLibPath, tmpDir, homeDir] {
            guard path.hasPrefix("/") else { return nil }
            for scalar in path.unicodeScalars {
                if scalar.value < 0x21 || scalar.value == 0x7F || scalar == ":" { return nil }
            }
        }
        return JvmLaunchOptions(resourcePath: resourcePath, runtimeLibPath: runtimeLibPath, tmpDir: tmpDir, homeDir: homeDir, maxHeapMB: maxHeapMB)
    }

    public var jvmArguments: [String] {
        [
            "-Djava.class.path=\(resourcePath)/server.jar",
            "-Xbootclasspath/a:\(resourcePath)/java-logging-shim.jar",
            "-Djava.home=\(runtimeLibPath)",
            "-Djava.io.tmpdir=\(tmpDir)",
            "-Duser.home=\(homeDir)",
            "-Djavax.net.ssl.trustStore=\(runtimeLibPath)/lib/security/cacerts",
            "-Djavax.net.ssl.trustStorePassword=changeit",
            "-Dfile.encoding=UTF-8",
            "-Djava.awt.headless=true",
            "-Djava.net.preferIPv4Stack=true",
            "-Dsun.net.inetaddr.ttl=0",           // no name cache: the jar refuses to start in loopback mode with one
            "-Dsun.net.inetaddr.negative.ttl=0",
            "-Dorg.slf4j.simpleLogger.defaultLogLevel=warn",
            "-XX:+UseSerialGC",
            "-Xms\(min(128, maxHeapMB))m",
            "-Xmx\(maxHeapMB)m",
            "-XX:NewSize=64m",
            "-XX:MaxNewSize=\(min(256, maxHeapMB / 2))m",
            "-Xss8m",
        ]
    }
}
