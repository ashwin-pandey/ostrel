import XCTest
@testable import PlatformCore

final class ReminderRequestTests: XCTestCase {
    private let now = ISO8601DateFormatter().date(from: "2026-12-01T12:00:00Z")!

    func testAValidRequestBecomesAnIntervalFromNow() throws {
        let r = try XCTUnwrap(ReminderRequest.parse(id: "ostrel.install.expiry", fireAt: "2026-12-04T12:00:00.000Z", title: "T", body: "B", now: now))
        XCTAssertEqual(r.interval, 3 * 24 * 3600)
        XCTAssertEqual(r.id, "ostrel.install.expiry")
    }

    func testDatesWithoutFractionsParseToo() {
        XCTAssertNotNil(ReminderRequest.parse(id: "a", fireAt: "2026-12-04T12:00:00Z", title: "T", body: "B", now: now))
    }

    func testPastNearlyNowAndFarFutureDatesAreRefused() {
        for fireAt in ["2026-12-01T11:59:59Z", "2026-12-01T12:00:00Z", "2026-12-01T12:00:00.5Z", "2027-02-01T12:00:00Z"] {
            XCTAssertNil(ReminderRequest.parse(id: "a", fireAt: fireAt, title: "T", body: "B", now: now), fireAt)
        }
    }

    func testBadIdsTextAndDatesAreRefused() {
        let ok = "2026-12-04T12:00:00Z"
        XCTAssertNil(ReminderRequest.parse(id: nil, fireAt: ok, title: "T", body: "B", now: now))
        for id in ["", "has space", "a/b", String(repeating: "x", count: 65), "é"] { XCTAssertNil(ReminderRequest.parse(id: id, fireAt: ok, title: "T", body: "B", now: now), id) }
        XCTAssertNil(ReminderRequest.parse(id: "a", fireAt: ok, title: "", body: "B", now: now))
        XCTAssertNil(ReminderRequest.parse(id: "a", fireAt: ok, title: "T", body: "", now: now))
        XCTAssertNil(ReminderRequest.parse(id: "a", fireAt: ok, title: String(repeating: "t", count: 101), body: "B", now: now))
        XCTAssertNil(ReminderRequest.parse(id: "a", fireAt: ok, title: "T", body: String(repeating: "b", count: 301), now: now))
        XCTAssertNil(ReminderRequest.parse(id: "a", fireAt: "tomorrow", title: "T", body: "B", now: now))
        XCTAssertNil(ReminderRequest.parse(id: "a", fireAt: nil, title: "T", body: "B", now: now))
    }
}
