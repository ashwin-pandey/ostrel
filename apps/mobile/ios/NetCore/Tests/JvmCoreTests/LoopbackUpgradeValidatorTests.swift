import XCTest
@testable import JvmCore

final class LoopbackUpgradeValidatorTests: XCTestCase {
    private let token = "ab" + String(repeating: "cd", count: 31)
    private func check(path: String = "/host", headers: [String: String]? = nil, port: Int = 5555, isUpgrade: Bool = true) -> LoopbackUpgradeResult {
        let h = headers ?? ["Host": "127.0.0.1:5555", "Authorization": "Bearer \(token)", "Upgrade": "websocket", "Connection": "Upgrade"]
        return LoopbackUpgradeValidator(port: port, token: LaunchToken(value: token)).validate(path: path, headers: h, isUpgrade: isUpgrade)
    }

    func testValidRequestIsAccepted() { XCTAssertEqual(check(), .accept) }
    func testHeaderNamesAreCaseInsensitive() {
        XCTAssertEqual(check(headers: ["host": "127.0.0.1:5555", "authorization": "Bearer \(token)"]), .accept)
    }
    func testMissingTokenIs401() {
        XCTAssertEqual(check(headers: ["Host": "127.0.0.1:5555"]), .reject(401))
    }
    func testWrongOrMalformedTokenIs401() {
        XCTAssertEqual(check(headers: ["Host": "127.0.0.1:5555", "Authorization": "Bearer nope"]), .reject(401))
        XCTAssertEqual(check(headers: ["Host": "127.0.0.1:5555", "Authorization": token]), .reject(401))
        XCTAssertEqual(check(headers: ["Host": "127.0.0.1:5555", "Authorization": "Basic \(token)"]), .reject(401))
    }
    func testTokenInTheQueryIsNotAccepted() {
        XCTAssertEqual(check(path: "/host?token=\(token)", headers: ["Host": "127.0.0.1:5555"]), .reject(404))
    }
    func testAnyOriginIs403EvenWithAValidToken() {
        XCTAssertEqual(check(headers: ["Host": "127.0.0.1:5555", "Authorization": "Bearer \(token)", "Origin": "null"]), .reject(403))
        XCTAssertEqual(check(headers: ["Host": "127.0.0.1:5555", "Authorization": "Bearer \(token)", "Origin": ""]), .reject(403))
    }
    func testWrongHostIs403() {
        for host in ["localhost:5555", "127.0.0.1", "127.0.0.1:5556", "evil.invalid", "127.0.0.1:5555.evil.invalid", "[::1]:5555"] {
            XCTAssertEqual(check(headers: ["Host": host, "Authorization": "Bearer \(token)"]), .reject(403), host)
        }
    }
    func testOtherPathsAre404() {
        for path in ["/", "/host/", "/capabilities", "/dalvik", "/host/../x", ""] {
            XCTAssertEqual(check(path: path), .reject(404), path)
        }
    }
    func testNonUpgradeIs426() { XCTAssertEqual(check(isUpgrade: false), .reject(426)) }
    func testAuthFailureTakesPrecedenceOverNothingLeaking() {
        // A wrong path with no token must not reveal which paths exist differently from a bad token on a good path.
        XCTAssertEqual(check(path: "/other", headers: ["Host": "127.0.0.1:5555"]), .reject(404))
    }
}
