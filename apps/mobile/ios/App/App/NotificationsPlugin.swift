import Foundation
import UserNotifications
import Capacitor

/// Local notifications only (no push, no server): the one install-expiry reminder. Requests are validated first
/// (ios/NetCore, ReminderRequest); a request with the same id replaces the pending one.
@objc(NotificationsPlugin)
public class NotificationsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NotificationsPlugin"
    public let jsName = "Notifications"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getPermission", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestPermission", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "schedule", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
    ]

    private var center: UNUserNotificationCenter { UNUserNotificationCenter.current() }

    @objc func getPermission(_ call: CAPPluginCall) {
        center.getNotificationSettings { settings in
            let status: String
            switch settings.authorizationStatus {
            case .notDetermined: status = "notDetermined"
            case .denied: status = "denied"
            default: status = "granted"
            }
            call.resolve(["status": status])
        }
    }

    @objc func requestPermission(_ call: CAPPluginCall) {
        center.requestAuthorization(options: [.alert, .sound]) { granted, _ in call.resolve(["granted": granted]) }
    }

    @objc func schedule(_ call: CAPPluginCall) {
        guard let request = ReminderRequest.parse(id: call.getString("id"), fireAt: call.getString("fireAt"), title: call.getString("title"), body: call.getString("body")) else {
            return call.reject("the reminder is not valid", "BAD_REQUEST")
        }
        let content = UNMutableNotificationContent()
        content.title = request.title
        content.body = request.body
        content.sound = .default
        center.removePendingNotificationRequests(withIdentifiers: [request.id])
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: request.interval, repeats: false)
        center.add(UNNotificationRequest(identifier: request.id, content: content, trigger: trigger)) { error in
            if let error { call.reject("could not schedule: \(error.localizedDescription)") } else { call.resolve() }
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), !id.isEmpty else { return call.reject("id is required") }
        center.removePendingNotificationRequests(withIdentifiers: [id])
        call.resolve()
    }
}
