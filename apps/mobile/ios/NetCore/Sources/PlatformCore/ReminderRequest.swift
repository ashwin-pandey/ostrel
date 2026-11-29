import Foundation

/// A local notification the web layer asked for, checked before the system is asked to schedule it.
struct ReminderRequest: Equatable {
    let id: String
    let title: String
    let body: String
    /// Seconds from `now` until it fires.
    let interval: TimeInterval

    static let maxAhead: TimeInterval = 30 * 24 * 3600

    /// nil unless: the id is a short plain identifier, title and body are non-empty and short, `fireAt` is an ISO date
    /// and falls between 1 second and 30 days from `now`. Dates in the past are refused rather than fired at once.
    static func parse(id: String?, fireAt: String?, title: String?, body: String?, now: Date = Date()) -> ReminderRequest? {
        guard let id, id.range(of: "^[A-Za-z0-9._-]{1,64}$", options: .regularExpression) != nil else { return nil }
        guard let title, let body, !title.isEmpty, title.count <= 100, !body.isEmpty, body.count <= 300 else { return nil }
        guard let fireAt, let date = date(from: fireAt) else { return nil }
        let interval = date.timeIntervalSince(now)
        guard interval >= 1, interval <= maxAhead else { return nil }
        return ReminderRequest(id: id, title: title, body: body, interval: interval)
    }

    private static func date(from text: String) -> Date? {
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = withFraction.date(from: text) { return d }
        return ISO8601DateFormatter().date(from: text)
    }
}
