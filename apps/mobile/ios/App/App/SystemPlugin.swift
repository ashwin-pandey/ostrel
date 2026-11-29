import Foundation
import UIKit
import SafariServices
import Capacitor

/// Two small system services: keep the screen on while reading, and open an https address in the system browser
/// (a Safari view inside the app, never the app's own web view). Anything that is not a plain https address is refused.
@objc(SystemPlugin)
public class SystemPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SystemPlugin"
    public let jsName = "System"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "keepAwake", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openUrl", returnType: CAPPluginReturnPromise),
    ]

    @objc func keepAwake(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? false
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = on
            call.resolve()
        }
    }

    @objc func openUrl(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), let url = SafeValues.openableUrl(raw) else {
            return call.reject("only https addresses can be opened", "BAD_URL")
        }
        DispatchQueue.main.async {
            guard let presenter = self.bridge?.viewController else { return call.reject("nothing to present from") }
            presenter.present(SFSafariViewController(url: url), animated: true)
            call.resolve()
        }
    }

    /// The screen must not stay awake once the app is no longer in front.
    public override func load() {
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            UIApplication.shared.isIdleTimerDisabled = false
        }
    }
}
