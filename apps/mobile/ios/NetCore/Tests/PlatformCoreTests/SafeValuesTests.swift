import XCTest
@testable import PlatformCore

final class SafeValuesTests: XCTestCase {
    func testFileNamesAreReducedToOnePlainName() {
        XCTAssertEqual(SafeValues.fileName("ostrel-backup-2026-12-01.json"), "ostrel-backup-2026-12-01.json")
        XCTAssertEqual(SafeValues.fileName("../../etc/passwd"), "passwd")
        XCTAssertEqual(SafeValues.fileName("a\\b\\c.json"), "c.json")
        XCTAssertEqual(SafeValues.fileName("/abs/path/x.json"), "x.json")
        XCTAssertEqual(SafeValues.fileName(".hidden"), "hidden")
        XCTAssertEqual(SafeValues.fileName("x\u{0}y\n.json"), "xy.json")
    }

    func testEmptyOrDotNamesBecomeBackupAndLongOnesAreCutKeepingTheExtension() {
        for odd in ["", "..", "/", "...", "   ", "a/"] where odd != "a/" { XCTAssertEqual(SafeValues.fileName(odd), "backup", odd.debugDescription) }
        let long = String(repeating: "x", count: 300) + ".json"
        let out = SafeValues.fileName(long)
        XCTAssertEqual(out.count, 100)
        XCTAssertTrue(out.hasSuffix(".json"))
    }

    func testOnlyHttpsAddressesCanBeOpened() {
        XCTAssertEqual(SafeValues.openableUrl("https://example.invalid/page?x=1")?.host, "example.invalid")
        XCTAssertEqual(SafeValues.openableUrl("HTTPS://Example.Invalid/")?.scheme?.lowercased(), "https")
        for bad in ["http://example.invalid/", "javascript:alert(1)", "data:text/html,hi", "file:///etc/passwd", "ostrel://x", "tel:123", "mailto:a@example.invalid", "//example.invalid/", "example.invalid", "", "https://", "https:///x", "https://user@example.invalid/", "https://user:pw@example.invalid/", "https://example.invalid/a b", "https://example.invalid/\n", "https://example.invalid\\@evil.invalid/"] {
            XCTAssertNil(SafeValues.openableUrl(bad), bad.debugDescription)
        }
        XCTAssertNil(SafeValues.openableUrl("https://example.invalid/" + String(repeating: "a", count: 3000)))
    }
}
