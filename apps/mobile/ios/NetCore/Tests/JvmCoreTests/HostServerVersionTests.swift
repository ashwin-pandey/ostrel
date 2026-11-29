import XCTest
@testable import JvmCore

final class HostServerVersionTests: XCTestCase {
    private func readyHandler(server: Any?) -> HostFrameHandler {
        let h = HostFrameHandler(send: { _ in }, close: { _ in }, net: { _, _ in })
        h.start()
        var frame: [String: Any] = ["v": 1, "t": "ready", "id": "hello"]
        if let server { frame["server"] = server }
        h.receive(try! JSONSerialization.data(withJSONObject: frame))
        return h
    }

    func testThePlainServerVersionFromReadyIsKept() {
        XCTAssertEqual(readyHandler(server: "1.2.3-abc1234").serverVersion, "1.2.3-abc1234")
    }

    func testAVersionWithPathsAddressesOrSpacesOrAbsurdLengthIsDropped() {
        XCTAssertNil(readyHandler(server: "bad version /private/x https://h").serverVersion)
        XCTAssertNil(readyHandler(server: String(repeating: "a", count: 200)).serverVersion)
        XCTAssertNil(readyHandler(server: 42).serverVersion)
        XCTAssertNil(readyHandler(server: nil).serverVersion)
    }
}
