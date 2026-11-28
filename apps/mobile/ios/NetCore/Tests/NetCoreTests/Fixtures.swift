import Foundation

/// packages/shared/fixtures, found relative to this file (apps/mobile/ios/NetCore/Tests/NetCoreTests/Fixtures.swift).
enum Fixtures {
    static let dir: URL = {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { url.deleteLastPathComponent() }
        return url.appendingPathComponent("packages/shared/fixtures", isDirectory: true)
    }()

    static func json(_ name: String) throws -> Any {
        try JSONSerialization.jsonObject(with: Data(contentsOf: dir.appendingPathComponent(name)))
    }
}
