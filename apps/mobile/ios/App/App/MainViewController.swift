import UIKit
import Capacitor

/// The app's root view controller. Capacitor 8 builds it in SceneDelegate (the storyboard is ignored), so local
/// native plugins are registered here, in `capacitorDidLoad`, as `bridge?.registerPluginInstance(MyPlugin())`.
class MainViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        // Local plugins are added here as their tasks land (signing, backup).
        bridge?.registerPluginInstance(SecretsPlugin())
        bridge?.registerPluginInstance(DbCryptoPlugin())
        bridge?.registerPluginInstance(DevicePlugin())
        bridge?.registerPluginInstance(NetPlugin())
        bridge?.registerPluginInstance(SigningPlugin())
        bridge?.registerPluginInstance(BackupPlugin())
        bridge?.registerPluginInstance(SystemPlugin())
        bridge?.registerPluginInstance(NotificationsPlugin())
        // JVM sources (ITT-99): the launcher is the Objective-C shim; without the runtime it reports unavailable.
        JvmLauncherRegistry.launcher = OstrelJvmHostLauncher()
        jvmLog("[JvmServer] launcher registered: \(JvmLauncherRegistry.launcher == nil ? "no" : "yes"), runtime binary present: \(OstrelJvmHostLauncher.runtimeBinaryPath() == nil ? "no" : "yes")")
        bridge?.registerPluginInstance(JvmServerPlugin())
    }
}
