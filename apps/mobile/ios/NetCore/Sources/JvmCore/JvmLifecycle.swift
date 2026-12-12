import Foundation

/// When the on-device JVM runs and stops (docs/JVM_LOOPBACK_PROTOCOL.md section 7). A pure state machine: it takes
/// events from the plugin (app lifecycle, memory warnings, socket state) and returns actions for the plugin to carry
/// out. It owns no timers or sockets.
///
/// The JVM is started on demand only and then stays: leaving the app does not stop it (iOS suspends the whole process, and the
/// VM comes back with it), and a memory warning only asks it to trim (`trimMemory`: drop caches, collect). It is shut down for an
/// explicit stop, or lost to a real failure. After either it cannot be created again inside the same process (a second
/// JNI_CreateJavaVM after the first VM is gone is not supported by the JDK, and no device check has shown the Zero VM to be an
/// exception), so later start requests report `restartNeeded`.
public struct JvmLifecycle: Equatable {
    public enum State: Equatable { case stopped, starting, running, stopping, needsRelaunch, reconnecting }

    public enum Event: Equatable {
        case startRequested, ready, startFailed
        case memoryWarning, enteredBackground, enteredForeground
        case stopRequested, shutdownComplete, connectionLost, pingTimedOut, pingAnswered, overloaded
        case reconnected, reconnectFailed
    }

    public enum Action: Equatable {
        case startJvm
        case sendShutdown
        case trimMemory
        case failPending(code: String)
        case reportRestartNeeded
        case reconnect
    }

    public private(set) var state: State = .stopped
    /// iOS freezes the process while the app is away, so a ping timer can run out on return without the VM being hung: a miss while
    /// away, and the first one after coming back, do not count (an answered ping clears the allowance).
    private var backgrounded = false
    private var resumeAllowance = false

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
        case (.running, .memoryWarning):
            return [.trimMemory]
        case (.running, .stopRequested):
            state = .stopping
            return [.sendShutdown]
        case (.stopping, .shutdownComplete):
            state = .needsRelaunch
            return [.failPending(code: "internal")]
        case (.running, .enteredBackground):
            backgrounded = true
            return []
        case (.running, .enteredForeground):
            if backgrounded { resumeAllowance = true }
            backgrounded = false
            return []
        case (.running, .pingAnswered):
            resumeAllowance = false
            return []
        case (.running, .pingTimedOut) where backgrounded:
            return []
        case (.running, .pingTimedOut) where resumeAllowance:
            resumeAllowance = false
            return []
        case (.running, .connectionLost):
            // The VM is still there; only the connection to it is gone (iOS may drop a connection while the app is suspended).
            // In-flight calls fail, and the host asks the jar for a new connection with its resume secret.
            state = .reconnecting
            return [.failPending(code: "reconnect"), .reconnect]
        case (.reconnecting, .reconnected):
            state = .running
            return []
        case (.reconnecting, .reconnectFailed):
            state = .needsRelaunch
            return [.failPending(code: "internal")]
        case (.starting, .connectionLost), (.running, .pingTimedOut):
            // Before the VM was ready there is nothing to reconnect to; a VM that stays silent is hung.
            state = .needsRelaunch
            return [.failPending(code: "internal")]
        default:
            // Leaving or returning to the app, and an `overloaded` answer (one call too many, which core already handles), change nothing.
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

    /// Takes back the last allowance: a start that failed before the VM was ready is not a restart, and must not leave the person
    /// locked out for a minute after two failed attempts.
    public mutating func refundLast() {
        if !times.isEmpty { times.removeLast() }
    }
}
