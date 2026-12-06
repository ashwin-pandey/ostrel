import XCTest
@testable import JvmCore

final class LaunchTokenTests: XCTestCase {
    func testTokenIs256BitsAsLowercaseHex() {
        let token = LaunchToken.generate()
        XCTAssertEqual(token.value.count, 64)
        XCTAssertNotNil(token.value.range(of: "^[0-9a-f]{64}$", options: .regularExpression))
    }

    func testEveryLaunchGetsADifferentToken() {
        let values = Set((0..<50).map { _ in LaunchToken.generate().value })
        XCTAssertEqual(values.count, 50)
    }

    func testMatchesOnlyTheExactToken() {
        let token = LaunchToken.generate()
        XCTAssertTrue(token.matches(token.value))
        XCTAssertFalse(token.matches(String(token.value.dropLast()) + (token.value.last == "0" ? "1" : "0")))
        XCTAssertFalse(token.matches(""))
        XCTAssertFalse(token.matches(token.value + "0"))
        XCTAssertFalse(token.matches(String(token.value.dropLast())))
    }

    func testTokenNeverAppearsInDescriptions() {
        let token = LaunchToken.generate()
        XCTAssertFalse("\(token)".contains(token.value))
        XCTAssertFalse(String(reflecting: token).contains(token.value))
        XCTAssertFalse(String(describing: token).contains(token.value))
    }

    func testInjectedRandomSourceIsUsedAndFailureIsReported() {
        XCTAssertEqual(LaunchToken.generate(random: { _ in [UInt8](repeating: 0xAB, count: 32) })?.value, String(repeating: "ab", count: 32))
        XCTAssertNil(LaunchToken.generate(random: { _ in nil }))
        XCTAssertNil(LaunchToken.generate(random: { _ in [UInt8](repeating: 1, count: 31) }))
    }

    func testTheSha256OfASecretIsLowerCaseHexOfTheUtf8BytesOfItsText() {
        XCTAssertEqual(LaunchToken(value: "abc").sha256Hex, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        let secret = LaunchToken.generate()
        XCTAssertEqual(secret.sha256Hex.count, 64)
        XCTAssertNotEqual(secret.sha256Hex, secret.value, "the hash is not the secret")
    }
}
