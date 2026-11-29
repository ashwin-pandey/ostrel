import XCTest
@testable import JvmCore

final class JvmLifecycleTests: XCTestCase {
    func testStartsOnDemandOnly() {
        var l = JvmLifecycle()
        XCTAssertEqual(l.state, .stopped)
        XCTAssertEqual(l.handle(.startRequested), [.startJvm])
        XCTAssertEqual(l.state, .starting)
        XCTAssertEqual(l.handle(.startRequested), [], "a second request while starting does nothing")
        XCTAssertEqual(l.handle(.ready), [])
        XCTAssertEqual(l.state, .running)
        XCTAssertEqual(l.handle(.startRequested), [], "already running")
    }

    func testStartFailureEndsInFailedAndReportsIt() {
        var l = JvmLifecycle()
        _ = l.handle(.startRequested)
        XCTAssertEqual(l.handle(.startFailed), [.failPending(code: "internal")])
        XCTAssertEqual(l.state, .stopped, "the VM was never created, so a later start is allowed")
    }

    func testMemoryWarningShutsDownAndFailsNothingSilently() {
        var l = running()
        XCTAssertEqual(l.handle(.memoryWarning), [.sendShutdown])
        XCTAssertEqual(l.state, .stopping)
        XCTAssertEqual(l.handle(.shutdownComplete), [.failPending(code: "internal")])
        XCTAssertEqual(l.state, .needsRelaunch)
    }

    func testMemoryWarningWhileNotRunningDoesNothing() {
        var l = JvmLifecycle()
        XCTAssertEqual(l.handle(.memoryWarning), [])
        XCTAssertEqual(l.state, .stopped)
    }

    func testBackgroundStartsAGraceTimerAndForegroundCancelsIt() {
        var l = running()
        XCTAssertEqual(l.handle(.enteredBackground), [.scheduleBackgroundTimer(seconds: JvmLifecycle.backgroundGraceSeconds)])
        XCTAssertEqual(l.handle(.enteredForeground), [.cancelBackgroundTimer])
        XCTAssertEqual(l.state, .running)
    }

    func testBackgroundTimerExpiryShutsDown() {
        var l = running()
        _ = l.handle(.enteredBackground)
        XCTAssertEqual(l.handle(.backgroundTimerFired), [.sendShutdown])
        XCTAssertEqual(l.state, .stopping)
    }

    func testStaleBackgroundTimerAfterForegroundIsIgnored() {
        var l = running()
        _ = l.handle(.enteredBackground)
        _ = l.handle(.enteredForeground)
        XCTAssertEqual(l.handle(.backgroundTimerFired), [])
        XCTAssertEqual(l.state, .running)
    }

    func testAfterShutdownTheVmCannotBeRestartedInThisProcess() {
        var l = running()
        _ = l.handle(.memoryWarning)
        _ = l.handle(.shutdownComplete)
        XCTAssertEqual(l.handle(.startRequested), [.reportRestartNeeded])
        XCTAssertEqual(l.state, .needsRelaunch)
    }

    func testConnectionLossWhileRunningFailsPendingAndNeedsRelaunch() {
        var l = running()
        XCTAssertEqual(l.handle(.connectionLost), [.failPending(code: "internal")])
        XCTAssertEqual(l.state, .needsRelaunch)
    }

    func testHungJvmIsTreatedAsConnectionLoss() {
        var l = running()
        XCTAssertEqual(l.handle(.pingTimedOut), [.failPending(code: "internal")])
        XCTAssertEqual(l.state, .needsRelaunch)
    }

    func testOverloadedMeansShutdownOnDemand() {
        var l = running()
        XCTAssertEqual(l.handle(.overloaded), [.sendShutdown])
        XCTAssertEqual(l.state, .stopping)
    }

    func testEventsInTheWrongStateAreIgnored() {
        var l = JvmLifecycle()
        for e: JvmLifecycle.Event in [.ready, .shutdownComplete, .backgroundTimerFired, .connectionLost, .pingTimedOut, .overloaded, .enteredBackground] {
            XCTAssertEqual(l.handle(e), [], "\(e)")
            XCTAssertEqual(l.state, .stopped)
        }
    }

    func testRestartLimiterAllowsTwoPerMinute() {
        var limiter = RestartLimiter(maxPerWindow: 2, windowSeconds: 60)
        XCTAssertTrue(limiter.allow(now: 0))
        XCTAssertTrue(limiter.allow(now: 10))
        XCTAssertFalse(limiter.allow(now: 20))
        XCTAssertTrue(limiter.allow(now: 61))
    }

    func testHeapSettingResolvesAndClamps() {
        XCTAssertEqual(JvmLaunchOptions.resolveHeap(stored: nil), JvmLaunchOptions.defaultHeapMB)
        XCTAssertEqual(JvmLaunchOptions.resolveHeap(stored: 256), 256)
        XCTAssertEqual(JvmLaunchOptions.resolveHeap(stored: 1), JvmLaunchOptions.minHeapMB)
        XCTAssertEqual(JvmLaunchOptions.resolveHeap(stored: 1 << 30), JvmLaunchOptions.maxHeapMB)
    }

    private func running() -> JvmLifecycle {
        var l = JvmLifecycle()
        _ = l.handle(.startRequested)
        _ = l.handle(.ready)
        return l
    }
}
