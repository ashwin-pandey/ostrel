import XCTest
@testable import NetCore

final class AddressPolicyTests: XCTestCase {
    func testEveryRowOfPrivateAddressesJson() throws {
        let rows = try XCTUnwrap(Fixtures.json("private-addresses.json") as? [[String: Any]])
        XCTAssertGreaterThan(rows.count, 60)
        for row in rows {
            let ip = try XCTUnwrap(row["ip"] as? String)
            let expected = try XCTUnwrap(row["private"] as? Bool)
            XCTAssertEqual(AddressPolicy.isPrivate(ip), expected, "\(ip) should be \(expected ? "private" : "public")")
        }
    }

    func testUnparsableAddressesAreTreatedAsPrivate() {
        for bad in ["", "example.com", "1.2.3", "1.2.3.4.5", "256.1.1.1", "1.2.3.-4", "::g", "fe80::1%en0", "1:2:3:4:5:6:7:8:9", "0x7f.0.0.1", "[::1]"] {
            XCTAssertTrue(AddressPolicy.isPrivate(bad), "\(bad) must fail closed")
        }
    }

    func testNat64AndSixToFourEmbedThePrivateV4() {
        XCTAssertTrue(AddressPolicy.isPrivate("64:ff9b::a00:1"))
        XCTAssertTrue(AddressPolicy.isPrivate("2002:7f00:1::"))
        XCTAssertFalse(AddressPolicy.isPrivate("64:ff9b::808:808"))
    }
}
