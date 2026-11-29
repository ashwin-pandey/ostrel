import XCTest
@testable import NetCore

final class RequestPolicyTests: XCTestCase {
    func testHeadersTheAdapterOwnsAreDroppedButTheCookieSetByCoreIsKept() {
        let out = RequestPolicy.sanitize([
            "Host": "evil.invalid", "Cookie": "a=b", "Content-Length": "5", "Connection": "keep-alive", "Transfer-Encoding": "chunked", "Upgrade": "websocket",
            "Proxy-Authorization": "x", "proxy-connection": "x", "Referer": "https://example.invalid/", "X-Probe": "yes",
        ])
        XCTAssertEqual(out, ["cookie": "a=b", "referer": "https://example.invalid/", "x-probe": "yes"])
    }

    func testMalformedHeaderNamesAndValuesAreDropped() {
        let out = RequestPolicy.sanitize(["Bad Name": "x", "": "x", "ok": "line\r\nInjected: 1", "ok2": "nul\0", "fine": "v"])
        XCTAssertEqual(out, ["fine": "v"])
    }

    func testSaveToStaysInsideTheRoot() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("netcore-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        XCTAssertEqual(try RequestPolicy.savePath("a/./b//c.bin", root: root).path, root.appendingPathComponent("a/b/c.bin").path)
        for bad in ["../x", "/etc/passwd", "a/../../x", "a\\b", "", ".", "a\0b"] {
            XCTAssertThrowsError(try RequestPolicy.savePath(bad, root: root), bad.debugDescription) { e in XCTAssertEqual((e as? NetError)?.code, .pathEscape) }
        }
    }

    func testSaveToRefusesASymlinkThatLeavesTheRoot() throws {
        let fm = FileManager.default
        let base = fm.temporaryDirectory.appendingPathComponent("netcore-\(UUID().uuidString)")
        let root = base.appendingPathComponent("root"), outside = base.appendingPathComponent("outside")
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        try fm.createDirectory(at: outside, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: base) }
        try fm.createSymbolicLink(at: root.appendingPathComponent("link"), withDestinationURL: outside)
        XCTAssertThrowsError(try RequestPolicy.savePath("link/file.bin", root: root)) { e in XCTAssertEqual((e as? NetError)?.code, .pathEscape) }
    }
}

final class SetCookieSplitterTests: XCTestCase {
    func testSeparatesCookiesButNotTheCommaInAnExpiresDate() {
        let joined = "a=1; Path=/; Expires=Wed, 21 Oct 2026 07:28:00 GMT, b=2; Secure; HttpOnly, c=3"
        XCTAssertEqual(SetCookieSplitter.split(joined), ["a=1; Path=/; Expires=Wed, 21 Oct 2026 07:28:00 GMT", "b=2; Secure; HttpOnly", "c=3"])
    }

    func testASingleCookieAndEmptyInput() {
        XCTAssertEqual(SetCookieSplitter.split("sid=abc; Path=/"), ["sid=abc; Path=/"])
        XCTAssertEqual(SetCookieSplitter.split(""), [])
    }

    func testAValueWithACommaInsideIsNotSplitUnlessANewNameFollows() {
        XCTAssertEqual(SetCookieSplitter.split("a=x,y; Path=/"), ["a=x,y; Path=/"])
        XCTAssertEqual(SetCookieSplitter.split("a=1,b=2"), ["a=1", "b=2"])
    }
}

final class AcceptEncodingTests: XCTestCase {
    func testACallerSetAcceptEncodingIsDroppedSoTheHostDecidesWhatItCanDecode() {
        let out = RequestPolicy.sanitize(["Accept-Encoding": "zstd", "accept-encoding": "br", "X-Other": "1"])
        XCTAssertNil(out["accept-encoding"])
        XCTAssertEqual(out["x-other"], "1")
    }
}

