import Foundation

/// Checks for values that come from the web layer before a native API acts on them.
enum SafeValues {
    /// The largest file the share sheet or the picker will carry (a backup is JSON text, never content).
    static let maxFileBytes = 20 * 1024 * 1024

    /// One plain file name: no folders, no control characters, no leading dots, at most 100 characters.
    static func fileName(_ raw: String) -> String {
        let leaf = raw.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? ""
        let cleaned = String(String.UnicodeScalarView(leaf.unicodeScalars.filter { $0.value >= 0x20 && $0.value != 0x7f }))
        var name = cleaned.trimmingCharacters(in: CharacterSet(charactersIn: ". ").union(.whitespaces))
        if name.count > 100 {
            let ext = (name as NSString).pathExtension
            let stem = String(((name as NSString).deletingPathExtension).prefix(max(1, 99 - ext.count)))
            name = ext.isEmpty ? stem : "\(stem).\(ext)"
        }
        return name.isEmpty ? "backup" : name
    }

    /// An address the system browser may open: https only, with a host, no credentials, no control characters,
    /// spaces or backslashes. Everything else (http, javascript:, data:, file:, custom schemes) is nil.
    static func openableUrl(_ raw: String) -> URL? {
        guard raw.utf8.count <= 2048, raw.lowercased().hasPrefix("https://") else { return nil }
        if raw.unicodeScalars.contains(where: { $0.value <= 0x20 || $0.value == 0x7f || $0 == "\\" }) { return nil }
        guard let url = URL(string: raw), url.scheme?.lowercased() == "https", let host = url.host, !host.isEmpty, url.user == nil, url.password == nil else { return nil }
        return url
    }
}
