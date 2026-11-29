import XCTest
@testable import PlatformCore

final class ProvisioningProfileTests: XCTestCase {
    /// A stand-in for a real profile: CMS-looking binary junk, then the XML plist, then more junk.
    private func sample(extra: String = "") -> Data {
        let plist = """
        <?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
        <plist version="1.0"><dict>
          <key>AppIDName</key><string>Example</string>
          <key>CreationDate</key><date>2026-11-28T20:33:31Z</date>
          <key>ExpirationDate</key><date>2026-12-05T20:33:31Z</date>
          <key>TeamIdentifier</key><array><string>ABCDE12345</string></array>
          <key>Entitlements</key><dict><key>application-identifier</key><string>ABCDE12345.dev.example.app</string></dict>
          \(extra)
        </dict></plist>
        """
        return Data([0x30, 0x80, 0x06, 0x09, 0xff, 0x00]) + Data(plist.utf8) + Data([0x00, 0x01, 0x02, 0xff])
    }

    func testParsesExpirationDateFromASampleEmbeddedPlist() throws {
        let dates = try XCTUnwrap(ProvisioningProfile.parse(sample()))
        XCTAssertEqual(dates.expiresAt, ISO8601DateFormatter().date(from: "2026-12-05T20:33:31Z"))
        XCTAssertEqual(dates.createdAt, ISO8601DateFormatter().date(from: "2026-11-28T20:33:31Z"))
    }

    func testSevenDaysBetweenCreationAndExpiry() throws {
        let d = try XCTUnwrap(ProvisioningProfile.parse(sample()))
        XCTAssertEqual(d.expiresAt!.timeIntervalSince(d.createdAt!), 7 * 24 * 3600)
    }

    /// The value type has only two fields, so the team id, bundle id and Apple Account cannot leave through it.
    func testTheResultCarriesNoTeamIdBundleIdOrAccount() throws {
        let d = try XCTUnwrap(ProvisioningProfile.parse(sample()))
        let labels = Mirror(reflecting: d).children.compactMap(\.label).sorted()
        XCTAssertEqual(labels, ["createdAt", "expiresAt"])
        let text = String(describing: d) + ProvisioningProfile.iso(d.expiresAt!)
        for secret in ["ABCDE12345", "dev.example.app", "Example"] { XCTAssertFalse(text.contains(secret), secret) }
    }

    func testAProfileWithOnlyOneDateStillParses() {
        let plist = "<?xml version=\"1.0\"?><plist version=\"1.0\"><dict><key>ExpirationDate</key><date>2026-12-05T20:33:31Z</date></dict></plist>"
        let d = ProvisioningProfile.parse(Data(plist.utf8))
        XCTAssertNotNil(d?.expiresAt)
        XCTAssertNil(d?.createdAt)
    }

    func testNoPlistOrANonsensePlistIsNil() {
        XCTAssertNil(ProvisioningProfile.parse(Data()))
        XCTAssertNil(ProvisioningProfile.parse(Data([1, 2, 3, 4])))
        XCTAssertNil(ProvisioningProfile.parse(Data("<?xml version=\"1.0\"?><plist><dict><key>Other</key><string>x</string></dict></plist>".utf8)))
        XCTAssertNil(ProvisioningProfile.parse(Data("<?xml broken </plist>".utf8)))
        XCTAssertNil(ProvisioningProfile.parse(Data("</plist> then <?xml".utf8)))
    }

    func testIsoRoundTripsThroughTheFormatTheWebLayerParses() throws {
        let d = try XCTUnwrap(ProvisioningProfile.parse(sample()))
        XCTAssertEqual(ProvisioningProfile.iso(d.expiresAt!), "2026-12-05T20:33:31.000Z")
    }
}
