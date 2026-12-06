import XCTest
@testable import JvmCore

final class JvmStatusReportTests: XCTestCase {
    private func snap(embedded: Bool = true, footprint: Double? = 72.5, available: Double? = 1800.2, heap: Int = 512) -> JvmRuntimeSnapshot {
        JvmRuntimeSnapshot(runtimeEmbedded: embedded, footprintMB: footprint, availableMB: available, heapSettingMB: heap)
    }

    func testReportsStateRuntimeHeapAndRoundedMemory() {
        let r = JvmStatusReport.make(state: .running, snapshot: snap())
        XCTAssertEqual(r["state"] as? String, "running")
        XCTAssertEqual(r["runtimeEmbedded"] as? Bool, true)
        XCTAssertEqual(r["heapMB"] as? Int, 512)
        XCTAssertEqual(r["footprintMB"] as? Int, 73)
        XCTAssertEqual(r["availableMB"] as? Int, 1800)
        XCTAssertEqual(r["restartNeeded"] as? Bool, false)
    }

    func testLaunchIdIsReportedWhenKnownAndLeftOutOtherwise() {
        let with = JvmRuntimeSnapshot(runtimeEmbedded: true, footprintMB: nil, availableMB: nil, heapSettingMB: 512, launchId: "L-1")
        XCTAssertEqual(JvmStatusReport.make(state: .running, snapshot: with)["launchId"] as? String, "L-1")
        XCTAssertNil(JvmStatusReport.make(state: .stopped, snapshot: snap())["launchId"])
    }

    func testTheStartFailureReasonIsReportedAsDetail() {
        let s = JvmRuntimeSnapshot(runtimeEmbedded: true, footprintMB: nil, availableMB: nil, heapSettingMB: 512, detail: "The Java VM could not be created.")
        XCTAssertEqual(JvmStatusReport.make(state: .stopped, snapshot: s)["detail"] as? String, "The Java VM could not be created.")
        XCTAssertNil(JvmStatusReport.make(state: .stopped, snapshot: snap())["detail"])
    }

    func testTheServerVersionIsReportedWhenKnown() {
        let s = JvmRuntimeSnapshot(runtimeEmbedded: true, footprintMB: nil, availableMB: nil, heapSettingMB: 512, serverVersion: "1.2.3-abc")
        XCTAssertEqual(JvmStatusReport.make(state: .running, snapshot: s)["serverVersion"] as? String, "1.2.3-abc")
        XCTAssertNil(JvmStatusReport.make(state: .running, snapshot: snap())["serverVersion"])
    }

    func testNoRuntimeIsSaidPlainlyEvenWhenStopped() {
        let r = JvmStatusReport.make(state: .stopped, snapshot: snap(embedded: false))
        XCTAssertEqual(r["runtimeEmbedded"] as? Bool, false)
        XCTAssertEqual(r["state"] as? String, "stopped")
    }

    func testRelaunchNeededIsFlagged() {
        XCTAssertEqual(JvmStatusReport.make(state: .needsRelaunch, snapshot: snap())["restartNeeded"] as? Bool, true)
        for s: JvmLifecycle.State in [.stopped, .starting, .running, .stopping] {
            XCTAssertEqual(JvmStatusReport.make(state: s, snapshot: snap())["restartNeeded"] as? Bool, false)
        }
    }

    func testUnknownOrInvalidMemoryReadingsAreLeftOutNotZeroed() {
        let r = JvmStatusReport.make(state: .running, snapshot: snap(footprint: nil, available: -1))
        XCTAssertNil(r["footprintMB"])
        XCTAssertNil(r["availableMB"])
        XCTAssertEqual(JvmStatusReport.make(state: .running, snapshot: snap(available: 0))["availableMB"] as? Int, 0)
    }

    func testHeapSettingIsClampedLikeTheLaunchOptions() {
        XCTAssertEqual(JvmStatusReport.make(state: .stopped, snapshot: snap(heap: 1))["heapMB"] as? Int, JvmLaunchOptions.minHeapMB)
        XCTAssertEqual(JvmStatusReport.make(state: .stopped, snapshot: snap(heap: 1 << 30))["heapMB"] as? Int, JvmLaunchOptions.maxHeapMB)
    }

    func testNothingInTheReportNamesAPathAddressPortOrToken() {
        let r = JvmStatusReport.make(state: .running, snapshot: snap())
        let keys = r.keys.joined(separator: ",").lowercased()
        for banned in ["path", "url", "port", "token", "host", "address"] { XCTAssertFalse(keys.contains(banned), banned) }
        XCTAssertTrue(r.values.allSatisfy { $0 is String || $0 is Bool || $0 is Int })
    }
}

final class JvmStatusMaxCallsTests: XCTestCase {
    func testTheJarsConcurrencyIsReportedWhenKnown() {
        let s = JvmRuntimeSnapshot(runtimeEmbedded: true, footprintMB: nil, availableMB: nil, heapSettingMB: 512, maxCalls: 6)
        XCTAssertEqual(JvmStatusReport.make(state: .running, snapshot: s)["maxCalls"] as? Int, 6)
        let none = JvmRuntimeSnapshot(runtimeEmbedded: true, footprintMB: nil, availableMB: nil, heapSettingMB: 512)
        XCTAssertNil(JvmStatusReport.make(state: .running, snapshot: none)["maxCalls"])
    }

    func testItIsClampedAgainLikeTheHandlerDoes() {
        let s = JvmRuntimeSnapshot(runtimeEmbedded: true, footprintMB: nil, availableMB: nil, heapSettingMB: 512, maxCalls: 500)
        XCTAssertEqual(JvmStatusReport.make(state: .running, snapshot: s)["maxCalls"] as? Int, HostFrameHandler.maxCallsLimit)
    }

    func testReconnectingIsReportedAsStartingSoCallsWaitForIt() {
        let snapshot = JvmRuntimeSnapshot(runtimeEmbedded: true, footprintMB: nil, availableMB: nil, heapSettingMB: 512)
        let report = JvmStatusReport.make(state: .reconnecting, snapshot: snapshot)
        XCTAssertEqual(report["state"] as? String, "starting")
        XCTAssertEqual(report["restartNeeded"] as? Bool, false)
    }
}
