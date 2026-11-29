import Foundation

/// When the on-device JVM runs and stops (docs/JVM_LOOPBACK_PROTOCOL.md section 7). A pure state machine: it takes
/// events from the plugin (app lifecycle, memory warnings, socket state) and returns actions for the plugin to carry
/// out. It owns no timers or sockets.
///
/// The JVM is started on demand only. After it has been shut down (or lost) it cannot be created again inside the same
/// process, so later start requests report `restartNeeded`. Whether the Zero VM really cannot be re-created is to be
/// confirmed on a device (J2.4 device check); if it can, only `needsRelaunch` handling changes.
public struct JvmLifecycle: Equatable {
    public static let backgroundGraceSeconds = 30

    public enum State: Equatable { case stopped, starting, running, stopping, needsRelaunch }

    public enum Event: Equatable {
        case startRequested, ready, startFailed
        case memoryWarning, enteredBackground, enteredForeground, backgroundTimerFired
        case shutdownComplete, connectionLost, pingTimedOut, overloaded
    }

    public enum Action: Equatable {
        case startJvm
        case sendShutdown
        case failPending(code: String)
        case scheduleBackgroundTimer(seconds: Int)
        case cancelBackgroundTimer
        case reportRestartNeeded
    }

    public private(set) var state: State = .stopped
    private var backgrounded = false

    public init() {}

    public mutating func handle(_ event: Event) -> [Action] {
        switch (state, event) {
        case (.stopped, .startRequested):
            state = .starting
            return [.startJvm]
        case (.needsRelaunch, .startRequested):
            return [.reportRestartNeeded]
        case (.starting, .ready):
            state = .running
            return []
        case (.starting, .startFailed):
            state = .stopped
            return [.failPending(code: "internal")]
        case (.running, .memoryWarning), (.running, .backgroundTimerFired), (.running, .overloaded):
            if event == .backgroundTimerFired && !backgrounded { return [] }
            state = .stopping
            backgrounded = false
            return [.sendShutdown]
        case (.running, .enteredBackground):
            backgrounded = true
            return [.scheduleBackgroundTimer(seconds: Self.backgroundGraceSeconds)]
        case (.running, .enteredForeground):
            guard backgrounded else { return [] }
            backgrounded = false
            return [.cancelBackgroundTimer]
        case (.stopping, .shutdownComplete):
            state = .needsRelaunch
            return [.failPending(code: "internal")]
        case (.starting, .connectionLost), (.running, .connectionLost), (.running, .pingTimedOut):
            state = .needsRelaunch
            backgrounded = false
            return [.failPending(code: "internal")]
        default:
            return []
        }
    }
}

/// At most `maxPerWindow` restarts in any `windowSeconds` (protocol section 7: two per minute).
public struct RestartLimiter {
    private let maxPerWindow: Int
    private let windowSeconds: Double
    private var times: [Double] = []

    public init(maxPerWindow: Int, windowSeconds: Double) {
        self.maxPerWindow = maxPerWindow
        self.windowSeconds = windowSeconds
    }

    public mutating func allow(now: Double) -> Bool {
        times.removeAll { now - $0 >= windowSeconds }
        guard times.count < maxPerWindow else { return false }
        times.append(now)
        return true
    }
}
