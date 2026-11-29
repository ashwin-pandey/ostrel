import XCTest
@testable import JvmCore

final class HelloUserAgentTests: XCTestCase {
    func testHelloCarriesTheHostUserAgentAndKeepsItsOtherFields() throws {
        var sent: [[String: Any]] = []
        let h = HostFrameHandler(send: { sent.append(try! JSONSerialization.jsonObject(with: $0) as! [String: Any]) }, close: { _ in }, net: { _, _ in })
        h.start()
        let hello = try XCTUnwrap(sent.first)
        XCTAssertEqual(hello["t"] as? String, "hello")
        XCTAssertEqual(hello["v"] as? Int, 1)
        XCTAssertEqual(hello["userAgent"] as? String, ExtWebPolicy.hostUserAgent)
        XCTAssertEqual(hello["caps"] as? [String], ["net"])
        XCTAssertTrue(ExtWebPolicy.hostUserAgent.utf8.allSatisfy { $0 >= 0x20 && $0 <= 0x7E }, "the jar accepts printable ASCII only")
        XCTAssertLessThanOrEqual(ExtWebPolicy.hostUserAgent.utf8.count, 512)
    }
}
