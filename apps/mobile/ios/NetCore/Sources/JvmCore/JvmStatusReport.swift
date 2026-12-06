import Foundation

/// What the host could read about the runtime at one moment. Platform probes fill it (the plugin); this file only shapes it.
public struct JvmRuntimeSnapshot: Equatable {
    public let runtimeEmbedded: Bool
    /// The app's physical footprint in MB, nil when it could not be read.
    public let footprintMB: Double?
    /// Memory the app may still use before the system steps in, in MB, nil when it could not be read.
    public let availableMB: Double?
    public let heapSettingMB: Int
    /// Changes with every launch of the VM, nil before the first one. Core resends stored extension preferences when it changes.
    public let launchId: String?
    /// Why the last start failed (a short plain message), nil when it did not.
    public let detail: String?
    /// The jar's own version, from its `ready` message; nil until it has said.
    public let serverVersion: String?
    /// How many calls the jar runs at once, from its `ready`; nil until it has said.
    public let maxCalls: Int?

    public init(runtimeEmbedded: Bool, footprintMB: Double?, availableMB: Double?, heapSettingMB: Int, launchId: String? = nil, detail: String? = nil, serverVersion: String? = nil, maxCalls: Int? = nil) {
        self.runtimeEmbedded = runtimeEmbedded; self.footprintMB = footprintMB
        self.availableMB = availableMB; self.heapSettingMB = heapSettingMB; self.launchId = launchId; self.detail = detail; self.serverVersion = serverVersion; self.maxCalls = maxCalls
    }
}

/// The JSON-ready status the plugin returns (J8.4 data). Plain values only; never a path, address, port or token.
public enum JvmStatusReport {
    public static func make(state: JvmLifecycle.State, snapshot s: JvmRuntimeSnapshot) -> [String: Any] {
        var r: [String: Any] = [
            // While the connection to a running VM is being restored calls wait, exactly as while it starts.
            "state": state == .reconnecting ? "starting" : String(describing: state),
            "runtimeEmbedded": s.runtimeEmbedded,
            "heapMB": JvmLaunchOptions.resolveHeap(stored: s.heapSettingMB),
            "restartNeeded": state == .needsRelaunch,
        ]
        if let m = s.maxCalls { r["maxCalls"] = min(max(m, 1), HostFrameHandler.maxCallsLimit) }
        if let v = s.serverVersion { r["serverVersion"] = v }
        if let d = s.detail, !d.isEmpty { r["detail"] = d }
        if let id = s.launchId { r["launchId"] = id }
        if let f = s.footprintMB, f >= 0 { r["footprintMB"] = Int(f.rounded()) }
        if let a = s.availableMB, a >= 0 { r["availableMB"] = Int(a.rounded()) }
        return r
    }
}
