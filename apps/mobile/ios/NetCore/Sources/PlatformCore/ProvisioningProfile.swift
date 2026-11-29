import Foundation

/// The only two things the app reads from `embedded.mobileprovision`: when it expires and when it was created.
/// Nothing else in the profile (team id, bundle id, Apple Account, device list) is ever read into a value that can
/// reach the web layer.
struct ProvisioningDates: Equatable {
    let expiresAt: Date?
    let createdAt: Date?
}

enum ProvisioningProfile {
    /// `embedded.mobileprovision` is a signed (CMS) container with a plain XML plist inside. Finds that plist and reads
    /// `ExpirationDate` and `CreationDate`. Returns nil when there is no plist or it does not parse.
    static func parse(_ data: Data) -> ProvisioningDates? {
        guard let start = data.range(of: Data("<?xml".utf8)), let end = data.range(of: Data("</plist>".utf8), options: .backwards), start.lowerBound < end.upperBound else { return nil }
        let xml = data[start.lowerBound..<end.upperBound]
        guard let object = try? PropertyListSerialization.propertyList(from: Data(xml), options: [], format: nil), let dict = object as? [String: Any] else { return nil }
        let dates = ProvisioningDates(expiresAt: dict["ExpirationDate"] as? Date, createdAt: dict["CreationDate"] as? Date)
        return dates.expiresAt == nil && dates.createdAt == nil ? nil : dates
    }

    static func iso(_ date: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: date)
    }
}
