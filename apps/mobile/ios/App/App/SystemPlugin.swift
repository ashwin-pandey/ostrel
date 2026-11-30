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
        CAPPluginMethod(name: "deviceModel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "quit", returnType: CAPPluginReturnPromise),
    ]

    @objc func keepAwake(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? false
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = on
            call.resolve()
        }
    }

    /// The hardware identifier (for example `iPhone16,1`), the only device detail About shows. No name, no identifier of the person.
    @objc func deviceModel(_ call: CAPPluginCall) {
        var info = utsname()
        uname(&info)
        let model = withUnsafePointer(to: &info.machine) { $0.withMemoryRebound(to: CChar.self, capacity: Int(_SYS_NAMELEN)) { String(cString: $0) } }
        call.resolve(["model": model])
    }

    /// Quit on the "library cannot be opened" screen: go to the home screen, then end the process, so the next launch is a clean one.
    @objc func quit(_ call: CAPPluginCall) {
        call.resolve()
        DispatchQueue.main.async {
            UIControl().sendAction(#selector(URLSessionTask.suspend), to: UIApplication.shared, for: nil)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { exit(0) }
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
