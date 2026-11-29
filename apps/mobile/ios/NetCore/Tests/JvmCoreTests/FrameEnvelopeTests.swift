import XCTest
@testable import JvmCore

final class FrameEnvelopeTests: XCTestCase {
    private func parse(_ s: String) -> Result<FrameEnvelope, FrameError> { FrameEnvelope.parse(Data(s.utf8)) }

    func testParsesTypeAndId() throws {
        let f = try parse(#"{"v":1,"t":"ping","id":"a-1"}"#).get()
        XCTAssertEqual(f.type, "ping")
        XCTAssertEqual(f.id, "a-1")
    }
    func testRejectsOversizedFrame() {
        let pad = String(repeating: "x", count: FrameEnvelope.maxBytes)
        XCTAssertEqual(parse(#"{"v":1,"t":"ping","id":"a","p":"\#(pad)"}"#), .failure(.tooLarge))
    }
    func testRejectsNonJsonAndNonObjects() {
        XCTAssertEqual(parse("nope"), .failure(.malformed))
        XCTAssertEqual(parse("[1]"), .failure(.malformed))
    }
    func testRejectsMissingOrWrongVersion() {
        XCTAssertEqual(parse(#"{"t":"ping","id":"a"}"#), .failure(.badVersion))
        XCTAssertEqual(parse(#"{"v":2,"t":"ping","id":"a"}"#), .failure(.badVersion))
        XCTAssertEqual(parse(#"{"v":"1","t":"ping","id":"a"}"#), .failure(.badVersion))
    }
    func testRejectsBadIds() {
        XCTAssertEqual(parse(#"{"v":1,"t":"ping","id":""}"#), .failure(.malformed))
        XCTAssertEqual(parse(#"{"v":1,"t":"ping","id":"a b"}"#), .failure(.malformed))
        XCTAssertEqual(parse(#"{"v":1,"t":"ping","id":"\#(String(repeating: "a", count: 129))"}"#), .failure(.malformed))
    }
    func testRejectsMissingType() { XCTAssertEqual(parse(#"{"v":1,"id":"a"}"#), .failure(.malformed)) }
    func testFileNamesAcceptOnlyPlainNames() {
        XCTAssertTrue(FrameEnvelope.isSafeFileName("a1_b-2.bin"))
        for bad in ["", "../x", "a/b", "a\\b", ".", "..", String(repeating: "a", count: 65), "a b", "é"] {
            XCTAssertFalse(FrameEnvelope.isSafeFileName(bad), bad)
        }
    }
}
