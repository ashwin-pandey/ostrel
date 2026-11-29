import XCTest
@testable import JvmCore

/// The first load of a big extension converts its code in pure CPU: minutes on the phone. The load gets its own, longer budget,
/// the jar reports progress, and the host's clock must neither run out early nor count time the app was frozen.
final class LoadDeadlineTests: XCTestCase {
    func testTheHardDeadlineIsTheLoadTimeoutPlusFiveSeconds() {
        let d = LoadDeadline(startedAt: 100, timeoutMs: 300_000)
        XCTAssertEqual(d.state(at: 100 + 304.9), .running)
        XCTAssertEqual(d.state(at: 100 + 305), .hardTimeout)
    }

    func testWithoutProgressFramesThereIsNoIdleTimeout() {
        let d = LoadDeadline(startedAt: 0, timeoutMs: 300_000)
        XCTAssertEqual(d.state(at: 200), .running) // an older jar says nothing until it answers
    }

    func testOnceTheJarReportsProgressSilenceForTwentySecondsIsAnIdleTimeout() {
        var d = LoadDeadline(startedAt: 0, timeoutMs: 300_000)
        d.progress(at: 10)
        XCTAssertEqual(d.state(at: 29.9), .running)
        XCTAssertEqual(d.state(at: 30), .idleTimeout)
    }

    func testEachProgressFrameResetsTheIdleClock() {
        var d = LoadDeadline(startedAt: 0, timeoutMs: 300_000)
        d.progress(at: 10); d.progress(at: 25)
        XCTAssertEqual(d.state(at: 44), .running)
        XCTAssertEqual(d.state(at: 45), .idleTimeout)
    }

    func testProgressNeverExtendsPastTheHardCap() {
        var d = LoadDeadline(startedAt: 0, timeoutMs: 300_000)
        d.progress(at: 304)
        XCTAssertEqual(d.state(at: 305), .hardTimeout)
    }

    func testTimeSpentFrozenInTheBackgroundIsNotCounted() {
        var d = LoadDeadline(startedAt: 0, timeoutMs: 300_000)
        d.progress(at: 50)
        d.skipSuspended(450, now: 500) // frozen from 50 to 500
        XCTAssertEqual(d.state(at: 500), .running)   // the idle clock starts fresh: the jar's next tick is within 5 s
        XCTAssertEqual(d.state(at: 519), .running)
        XCTAssertEqual(d.state(at: 520), .idleTimeout)
        var d2 = LoadDeadline(startedAt: 0, timeoutMs: 300_000)
        d2.skipSuspended(450, now: 500)
        XCTAssertEqual(d2.state(at: 450 + 304), .running)
        XCTAssertEqual(d2.state(at: 450 + 305), .hardTimeout) // only the time awake counts against the budget
    }

    func testSkippingMoreThanHasPassedNeverMovesTheStartIntoTheFuture() {
        var d = LoadDeadline(startedAt: 100, timeoutMs: 300_000)
        d.skipSuspended(10_000, now: 120)
        XCTAssertEqual(d.state(at: 120 + 304), .running)
        XCTAssertEqual(d.state(at: 120 + 305), .hardTimeout)
    }

    func testTheTimeoutIsClampedToTheJarsRange() {
        XCTAssertEqual(LoadDeadline.clampedTimeoutMs(1), 1_000)
        XCTAssertEqual(LoadDeadline.clampedTimeoutMs(300_000), 300_000)
        XCTAssertEqual(LoadDeadline.clampedTimeoutMs(5_000_000), 600_000)
    }

    func testTheDefaultLoadBudgetIsFiveMinutes() {
        XCTAssertEqual(HostFrameHandler.loadTimeoutMs, 300_000)
    }
}

final class LoadFramesTests: XCTestCase {
    var sent: [[String: Any]] = []
    var progress: [LoadProgress] = []
    var lines: [String] = []
    var clock = 0.0
    var handler: HostFrameHandler!
    let sha = String(repeating: "ab", count: 32)

    override func setUp() {
        sent = []; progress = []; lines = []; clock = 0
        handler = HostFrameHandler(send: { [unowned self] d in sent.append(try! JSONSerialization.jsonObject(with: d) as! [String: Any]) }, close: { _ in }, net: { _, _ in },
                                   log: { [unowned self] in lines.append($0) }, now: { [unowned self] in clock })
        handler.onLoadProgress = { [unowned self] in progress.append($0) }
        handler.start()
        feed(["v": 1, "t": "ready", "id": "hello"])
        sent = []; lines = []
    }

    private func feed(_ o: [String: Any]) { handler.receive(try! JSONSerialization.data(withJSONObject: o)) }

    func testTheLoadFrameAsksForTheLongBudgetByDefaultAndClampsAnyOther() throws {
        handler.loadApk(pkg: "a.b", file: "r.apk", sha256: sha) { _ in }
        XCTAssertEqual(sent.last?["timeoutMs"] as? Int, 300_000)
        handler.loadApk(pkg: "a.b", file: "r.apk", sha256: sha, timeoutMs: 9_999_999) { _ in }
        XCTAssertEqual(sent.last?["timeoutMs"] as? Int, 600_000)
        handler.loadApk(pkg: "a.b", file: "r.apk", sha256: sha, timeoutMs: 10) { _ in }
        XCTAssertEqual(sent.last?["timeoutMs"] as? Int, 1_000)
    }

    func testAProgressFrameForALoadInFlightIsReportedAndDoesNotCompleteIt() throws {
        var result: Result<Data, RpcError>?
        handler.loadApk(pkg: "a.b", file: "r.apk", sha256: sha) { result = $0 }
        let id = try XCTUnwrap(sent.last?["id"] as? String)
        clock += 5
        feed(["v": 1, "t": "load.progress", "id": id, "step": "converting", "elapsedMs": 5000])
        XCTAssertEqual(progress, [LoadProgress(id: id, step: "converting", elapsedMs: 5000)])
        XCTAssertNil(result)
        clock += 40
        feed(["v": 1, "t": "load.progress", "id": id, "step": "starting", "elapsedMs": 45_000])
        XCTAssertEqual(progress.last, LoadProgress(id: id, step: "starting", elapsedMs: 45_000))
        feed(["v": 1, "t": "rpc.result", "id": id, "ok": true, "value": ["versionCode": 1]])
        guard case .success? = result else { return XCTFail("the result must still complete the load") }
        XCTAssertTrue(lines.contains("[JvmServer] <- rpc.result id=\(id) ok=true code=- ms=45000"), lines.joined(separator: "\n"))
    }

    func testProgressForUnknownIdsOrWithBadFieldsIsIgnored() throws {
        handler.loadApk(pkg: "a.b", file: "r.apk", sha256: sha) { _ in }
        let id = try XCTUnwrap(sent.last?["id"] as? String)
        feed(["v": 1, "t": "load.progress", "id": "c99", "step": "converting", "elapsedMs": 1])
        feed(["v": 1, "t": "load.progress", "id": id, "step": "format-disk", "elapsedMs": 1])
        feed(["v": 1, "t": "load.progress", "id": id, "step": "converting", "elapsedMs": -1])
        feed(["v": 1, "t": "load.progress", "id": id, "step": "converting", "elapsedMs": "soon"])
        feed(["v": 1, "t": "load.progress", "id": id, "step": "converting"])
        XCTAssertEqual(progress, [])
    }

    func testProgressIsLoggedWithoutAnythingPrivateAndKeepsTheClockOfTheLoad() throws {
        handler.loadApk(pkg: "a.b", file: "r.apk", sha256: sha) { _ in }
        let id = try XCTUnwrap(sent.last?["id"] as? String)
        clock += 5
        feed(["v": 1, "t": "load.progress", "id": id, "step": "converting", "elapsedMs": 5000])
        XCTAssertTrue(lines.contains { $0.hasPrefix("[JvmServer] <- load.progress id=\(id)") }, lines.joined(separator: "\n"))
        XCTAssertFalse(lines.contains { $0.contains("a.b") || $0.contains("r.apk") })
    }
}
