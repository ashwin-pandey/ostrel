import Foundation
import Capacitor

/// Tells the web layer when this install stops opening. It reads `embedded.mobileprovision` (present in sideloaded
/// builds) and returns only the expiry and creation dates, plus the day this install first ran. It never returns the
/// team id, bundle id or Apple Account, and there is no method that could.
@objc(SigningPlugin)
public class SigningPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SigningPlugin"
    public let jsName = "Signing"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getProvisioningInfo", returnType: CAPPluginReturnPromise),
    ]

    private static let firstSeenKey = "ostrel.install.firstSeen"

    /// Stored once, on the first call after an install; an uninstall and reinstall starts a new count.
    private func firstSeen() -> String {
        let defaults = UserDefaults.standard
        if let stored = defaults.string(forKey: Self.firstSeenKey) { return stored }
        let now = ProvisioningProfile.iso(Date())
        defaults.set(now, forKey: Self.firstSeenKey)
        return now
    }

    @objc func getProvisioningInfo(_ call: CAPPluginCall) {
        var out: [String: Any] = ["present": false, "firstSeenAt": firstSeen()]
        if let path = Bundle.main.path(forResource: "embedded", ofType: "mobileprovision"), let data = FileManager.default.contents(atPath: path) {
            out["present"] = true
            if let dates = ProvisioningProfile.parse(data) {
                if let e = dates.expiresAt { out["expiresAt"] = ProvisioningProfile.iso(e) }
                if let c = dates.createdAt { out["createdAt"] = ProvisioningProfile.iso(c) }
            }
        }
        call.resolve(out)
    }
}
