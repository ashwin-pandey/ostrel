import Foundation
import Capacitor
import Security

/// Secrets live only in the Keychain: generic passwords under one service, readable after the first unlock,
/// never synced or backed up off this device. A missing key is not an error; every other Keychain failure rejects.
@objc(SecretsPlugin)
public class SecretsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SecretsPlugin"
    public let jsName = "Secrets"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "delete", returnType: CAPPluginReturnPromise),
    ]

    static let service = "ostrel.secrets"

    private static func query(_ key: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
        ]
    }

    private func fail(_ call: CAPPluginCall, _ what: String, _ status: OSStatus) {
        call.reject("keychain \(what) failed (status \(status))")
    }

    @objc func get(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else { return call.reject("key is required") }
        var q = Self.query(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &item)
        if status == errSecItemNotFound { return call.resolve(["value": NSNull()]) }
        guard status == errSecSuccess, let data = item as? Data, let value = String(data: data, encoding: .utf8) else {
            return fail(call, "read", status)
        }
        call.resolve(["value": value])
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else { return call.reject("key is required") }
        guard let value = call.getString("value") else { return call.reject("value is required") }
        let data = Data(value.utf8)
        let update = SecItemUpdate(Self.query(key) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if update == errSecSuccess { return call.resolve() }
        guard update == errSecItemNotFound else { return fail(call, "update", update) }
        var add = Self.query(key)
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(add as CFDictionary, nil)
        status == errSecSuccess ? call.resolve() : fail(call, "write", status)
    }

    @objc func delete(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else { return call.reject("key is required") }
        let status = SecItemDelete(Self.query(key) as CFDictionary)
        status == errSecSuccess || status == errSecItemNotFound ? call.resolve() : fail(call, "delete", status)
    }
}
