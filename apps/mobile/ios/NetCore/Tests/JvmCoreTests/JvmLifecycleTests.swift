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

    func testMemoryWarningTrimsAndKeepsTheVmRunning() {
        var l = running()
        XCTAssertEqual(l.handle(.memoryWarning), [.trimMemory])
        XCTAssertEqual(l.state, .running, "a memory warning must not stop the VM: it cannot be created again in this process")
        XCTAssertEqual(l.handle(.memoryWarning), [.trimMemory], "every warning trims again")
        XCTAssertEqual(l.handle(.startRequested), [], "and the next call still finds a running VM")
    }

    func testMemoryWarningWhileNotRunningDoesNothing() {
        var l = JvmLifecycle()
        XCTAssertEqual(l.handle(.memoryWarning), [])
        XCTAssertEqual(l.state, .stopped)
    }

    func testLeavingTheAppNeverStopsTheVm() {
        var l = running()
        XCTAssertEqual(l.handle(.enteredBackground), [], "no grace timer: iOS suspends the process, and the VM comes back with it")
        XCTAssertEqual(l.state, .running)
        XCTAssertEqual(l.handle(.enteredForeground), [])
        XCTAssertEqual(l.state, .running)
        XCTAssertEqual(l.handle(.startRequested), [])
    }

    func testAnExplicitStopShutsDownAndTheVmIsLostAfterwards() {
        var l = running()
        XCTAssertEqual(l.handle(.stopRequested), [.sendShutdown])
        XCTAssertEqual(l.state, .stopping)
        XCTAssertEqual(l.handle(.shutdownComplete), [.failPending(code: "internal")])
        XCTAssertEqual(l.state, .needsRelaunch)
    }

    func testStopWhileNotRunningDoesNothing() {
        var l = JvmLifecycle()
        XCTAssertEqual(l.handle(.stopRequested), [])
        XCTAssertEqual(l.state, .stopped)
    }

    func testAfterShutdownTheVmCannotBeRestartedInThisProcess() {
        var l = running()
        _ = l.handle(.stopRequested)
        _ = l.handle(.shutdownComplete)
        XCTAssertEqual(l.handle(.startRequested), [.reportRestartNeeded])
        XCTAssertEqual(l.state, .needsRelaunch)
    }

    func testConnectionLossWhileRunningFailsPendingAndTriesToReconnect() {
        var l = running()
        XCTAssertEqual(l.handle(.connectionLost), [.failPending(code: "reconnect"), .reconnect], "the VM is still there: only the connection to it is gone")
        XCTAssertEqual(l.state, .reconnecting)
    }

    func testASuccessfulReconnectGoesBackToRunning() {
        var l = running()
        _ = l.handle(.connectionLost)
        XCTAssertEqual(l.handle(.reconnected), [])
        XCTAssertEqual(l.state, .running)
        XCTAssertEqual(l.handle(.startRequested), [], "calls find a running VM again")
    }

    func testAFailedReconnectNeedsARelaunchOfTheApp() {
        var l = running()
        _ = l.handle(.connectionLost)
        XCTAssertEqual(l.handle(.reconnectFailed), [.failPending(code: "internal")])
        XCTAssertEqual(l.state, .needsRelaunch)
        XCTAssertEqual(l.handle(.startRequested), [.reportRestartNeeded])
    }

    func testWhileReconnectingCallsWaitAndOtherEventsChangeNothing() {
        var l = running()
        _ = l.handle(.connectionLost)
        for e: JvmLifecycle.Event in [.startRequested, .connectionLost, .memoryWarning, .enteredBackground, .enteredForeground, .overloaded, .pingAnswered, .pingTimedOut] {
            XCTAssertEqual(l.handle(e), [], "\(e)")
            XCTAssertEqual(l.state, .reconnecting, "\(e)")
        }
    }

    func testAConnectionLostBeforeTheJvmWasReadyStillNeedsARelaunch() {
        var l = JvmLifecycle()
        _ = l.handle(.startRequested)
        XCTAssertEqual(l.handle(.connectionLost), [.failPending(code: "internal")])
        XCTAssertEqual(l.state, .needsRelaunch, "nothing to reconnect to yet")
    }

    func testReconnectEventsOutsideReconnectingAreIgnored() {
        var l = running()
        XCTAssertEqual(l.handle(.reconnected), [])
        XCTAssertEqual(l.handle(.reconnectFailed), [])
        XCTAssertEqual(l.state, .running)
    }

    func testAfterAReconnectTheNextLossReconnectsAgain() {
        var l = running()
        _ = l.handle(.connectionLost)
        _ = l.handle(.reconnected)
        XCTAssertEqual(l.handle(.connectionLost), [.failPending(code: "reconnect"), .reconnect])
        XCTAssertEqual(l.state, .reconnecting)
    }

    func testAMissedPingWhileTheAppIsAwayIsNotAHungJvm() {
        var l = running()
        _ = l.handle(.enteredBackground)
        XCTAssertEqual(l.handle(.pingTimedOut), [], "iOS froze the process: the pong could not be read")
        XCTAssertEqual(l.state, .running)
    }

    func testTheFirstMissedPingAfterComingBackIsIgnoredAndTheNextOneCounts() {
        var l = running()
        _ = l.handle(.enteredBackground)
        _ = l.handle(.enteredForeground)
        XCTAssertEqual(l.handle(.pingTimedOut), [], "the timer ran out while the process was frozen")
        XCTAssertEqual(l.state, .running)
        XCTAssertEqual(l.handle(.pingTimedOut), [.failPending(code: "internal")], "a VM that stays silent while the app is in front is hung")
        XCTAssertEqual(l.state, .needsRelaunch)
    }

    func testAnAnsweredPingEndsTheGraceAfterComingBack() {
        var l = running()
        _ = l.handle(.enteredBackground)
        _ = l.handle(.enteredForeground)
        _ = l.handle(.pingAnswered)
        XCTAssertEqual(l.handle(.pingTimedOut), [.failPending(code: "internal")])
    }

    func testHungJvmIsTreatedAsConnectionLoss() {
        var l = running()
        XCTAssertEqual(l.handle(.pingTimedOut), [.failPending(code: "internal")])
        XCTAssertEqual(l.state, .needsRelaunch)
    }

    func testAnOverloadedAnswerIsNotAFailureOfTheVm() {
        var l = running()
        XCTAssertEqual(l.handle(.overloaded), [])
        XCTAssertEqual(l.state, .running)
    }

    func testEventsInTheWrongStateAreIgnored() {
        var l = JvmLifecycle()
        for e: JvmLifecycle.Event in [.ready, .shutdownComplete, .connectionLost, .pingTimedOut, .overloaded, .enteredBackground, .stopRequested] {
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

    func testAFailedStartDoesNotUseUpTheRestartAllowance() {
        var limiter = RestartLimiter(maxPerWindow: 2, windowSeconds: 60)
        for t in [0.0, 5, 10, 15] {
            XCTAssertTrue(limiter.allow(now: t), "start at \(t)")
            limiter.refundLast() // the start failed before the VM was ready: that is not a restart
        }
        XCTAssertTrue(limiter.allow(now: 20))
        XCTAssertTrue(limiter.allow(now: 25))
        XCTAssertFalse(limiter.allow(now: 30), "real restarts of a VM that was ready are still limited")
    }

    func testRefundWithNothingToRefundIsHarmless() {
        var limiter = RestartLimiter(maxPerWindow: 1, windowSeconds: 60)
        limiter.refundLast()
        XCTAssertTrue(limiter.allow(now: 0))
        XCTAssertFalse(limiter.allow(now: 1))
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
