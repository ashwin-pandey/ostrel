import Foundation

public enum JvmBridgeError: Error, Equatable {
    case startFailed(String)
}

/// The JNI entry point of the jar, as the host sees it: `EmbeddedBridge.start(int port, String dataDir, String token)`.
/// The token goes in as an argument after the VM is up, never on the command line or in the environment. `port` 0 asks
/// for an ephemeral port; the bound port is returned. The production implementation lives in the App target (JNI);
/// tests use a fake.
public protocol JvmBridge {
    func start(port: Int, dataDir: String, token: String) throws -> Int
}
