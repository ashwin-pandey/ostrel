import Foundation
import Capacitor
import UIKit
import os
import MachO

private let jvmLogger = Logger(subsystem: "ostrel", category: "JvmServer")

/// One line in the unified log, readable in Console on a phone: the text is marked public (a plain `NSLog` argument is shown as
/// `<private>` there). Callers only pass what is safe to publish: frame types, ids, codes, sizes and times.
func jvmLog(_ line: String) {
    jvmLogger.notice("\(line, privacy: .public)")
    // The same line goes to the diagnostics file, which can be pulled off the phone (os Logger lines cannot be read by
    // `devicectl --console`). Failures are marked as warnings.
    let bad = ["failed", "timed out", "timeout", "blocked", "no progress"].contains { line.contains($0) }
    jvmLogFile.append(level: bad ? "W" : "I", line)
}

/// `Library/Application Support/ostrel/diagnostics/jvm.log` (and `jvm.log.1`): created when first used, at most about 256 KB each.
let jvmLogFile: JvmLogFile = {
    let support = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0].appendingPathComponent("Application Support/ostrel/diagnostics", isDirectory: true)
    return JvmLogFile(directory: support)
}()

/// Owns the on-device JVM, the loopback port and the per-launch token. JavaScript never sees the port, the token or a
/// URL: it gets typed JSON calls only (docs/JVM_LOOPBACK_PROTOCOL.md). **Needs device**: not yet built or run.
///
/// The JSON surface is mapped in one place (`Surface`) so aligning it to the core `JvmPort` types later is a small change.
@objc(JvmServerPlugin)
public class JvmServerPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "JvmServerPlugin"
    public let jsName = "JvmServer"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "call", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "webSolvedAck", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "installApk", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "inspectApk", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "uninstallApk", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "netHandler", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "netReply", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "netFail", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "log", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readLog", returnType: CAPPluginReturnPromise),
    ]

    /// The only place that knows the JSON shapes crossing the Capacitor boundary.
    enum Surface {
        static func status(_ state: JvmLifecycle.State, heapMB: Int, launchId: String?, detail: String?, serverVersion: String?, maxCalls: Int?) -> [String: Any] {
            JvmStatusReport.make(state: state, snapshot: JvmRuntimeSnapshot(
                runtimeEmbedded: runtimeEmbedded(), footprintMB: footprintMB(), availableMB: availableMB(), heapSettingMB: heapMB, launchId: launchId, detail: detail, serverVersion: serverVersion, maxCalls: maxCalls))
        }

        /// The launcher is registered by the native shim and the runtime framework is in the bundle.
        static func runtimeEmbedded() -> Bool {
            guard JvmLauncherRegistry.launcher != nil, let res = Bundle.main.resourcePath else { return false }
            return FileManager.default.fileExists(atPath: res + "/Frameworks/OpenJDKRuntime.framework")
        }

        static func footprintMB() -> Double? {
            var info = task_vm_info_data_t()
            var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
            let kr = withUnsafeMutablePointer(to: &info) {
                $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
            }
            return kr == KERN_SUCCESS ? Double(info.phys_footprint) / 1_048_576 : nil
        }

        static func availableMB() -> Double? {
            let bytes = os_proc_available_memory()
            return bytes > 0 ? Double(bytes) / 1_048_576 : nil
        }
        static func error(_ e: RpcError) -> (message: String, code: String) { (e.message, e.code) }
        static let eventName = "jvmEvent"
        /// Emitted after a challenge is solved; JS stores the cookies in that source's jar and then calls `webSolvedAck`.
        static let webSolvedEvent = "webSolved"
        /// `key` is the plugin call the jar's rpc call belongs to (core's call id): JS finds the package and source by it.
        static func solved(_ s: WebSolved, key: String?) -> [String: Any] {
            ["callId": s.callId, "key": key as Any, "sourceKey": s.sourceKey as Any, "url": s.url,
             "cookies": s.cookies.map { ["name": $0.name, "value": $0.value, "domain": $0.domain, "path": $0.path,
                                         "secure": $0.secure, "httpOnly": $0.httpOnly, "expires": $0.expires as Any] }]
        }
    }

    private let queue = DispatchQueue(label: "ostrel.jvm")
    private var lifecycle = JvmLifecycle()
    private var limiter = RestartLimiter(maxPerWindow: 2, windowSeconds: 60)
    private var handler: HostFrameHandler?
    private var socket: URLSessionWebSocketTask?
    private var session: URLSession?
    private var startWaiters: [(Error?) -> Void] = []
    /// Fresh for every launch of the VM; core uses the change to send stored extension preferences again.
    private var launchId: String?
    /// The jar's version from its last `ready`; kept after the jar stops so the status can still say which one it was.
    private var serverVersion: String?
    /// How many calls the jar runs at once, from its last `ready` (already clamped by the handler).
    private var maxCalls: Int?
    /// Why the last start failed; shown in the status and on the error of `start`. Cleared by the next launch and by `ready`.
    private var startFailure: String?
    private var launchStartedAt = Date()
    private var startDeadline: DispatchSourceTimer?
    private static let startDeadlineSeconds = 25
    // Restoring a lost connection (iOS can drop it while the app is suspended). The VM is still running; only the socket is new.
    /// The port the jar listens on (loopback), known once it is up.
    private var jvmPort: Int?
    /// A second secret, never the launch token: the jar keeps only its hash from the first connection and accepts a new
    /// connection only from whoever knows it. Memory only, like the launch token.
    private var resumeSecret: LaunchToken?
    private var reconnectAttempt = 0
    private var reconnectDeadline: DispatchSourceTimer?
    private static let maxReconnectAttempts = 3
    private static let reconnectAnswerSeconds = 8
    private static let reconnectDelays: [Double] = [0.5, 1.5]
    private var probeId = 0
    private var probing = false
    private static let probeSeconds = 4
    private var heapMB = JvmLaunchOptions.resolveHeap(stored: UserDefaults.standard.object(forKey: "ostrel.jvm.heapMB") as? Int)
    private var observers: [NSObjectProtocol] = []
    private var webControllers: [String: ExtWebViewController] = [:]
    private var solvedWaiting: [String: () -> Void] = [:]
    private var netEnabled = false
    private var netWaiting: [String: (NetOutcome) -> Void] = [:]
    private var ioDir: URL?

    public override func load() {
        let nc = NotificationCenter.default
        func on(_ name: Notification.Name, _ event: JvmLifecycle.Event) {
            observers.append(nc.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in self?.queue.async { self?.apply(event) } })
        }
        on(UIApplication.didReceiveMemoryWarningNotification, .memoryWarning)
        on(UIApplication.didEnterBackgroundNotification, .enteredBackground)
        on(UIApplication.willEnterForegroundNotification, .enteredForeground)
        // Coming back to the front after a while away: find out at once whether the connection to the VM survived.
        observers.append(nc.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) { [weak self] _ in
            self?.queue.async { self?.probeConnection() }
        })
        // Loads can take minutes: ask the system for background time, and do not count time the app was frozen.
        observers.append(nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { [weak self] _ in
            self?.queue.async { self?.appWentToBackground() }
        })
        observers.append(nc.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil) { [weak self] _ in
            self?.queue.async { self?.appCameBack() }
        })
    }

    deinit { observers.forEach(NotificationCenter.default.removeObserver) }

    // MARK: Capacitor methods

    @objc func start(_ call: CAPPluginCall) {
        if let mb = call.getInt("heapMB") {
            heapMB = JvmLaunchOptions.resolveHeap(stored: mb)
            UserDefaults.standard.set(heapMB, forKey: "ostrel.jvm.heapMB")
        }
        queue.async {
            self.startWaiters.append { error in
                if let error { call.reject(error.localizedDescription, Self.isRestartNeeded(error) ? "RESTART_NEEDED" : "START_FAILED") } else { call.resolve(Surface.status(self.lifecycle.state, heapMB: self.heapMB, launchId: self.launchId, detail: self.startFailure, serverVersion: self.serverVersion, maxCalls: self.maxCalls)) }
            }
            switch self.lifecycle.state {
            case .running: self.finishWaiters(nil)
            case .starting, .reconnecting: break // calls wait until the VM is up, or its connection is back
            case .needsRelaunch: self.finishWaiters(Self.restartNeededError(self.startFailure))
            case .stopping: self.finishWaiters(NSError(domain: "jvm", code: 2, userInfo: [NSLocalizedDescriptionKey: "stopping"]))
            case .stopped:
                guard self.limiter.allow(now: Date().timeIntervalSince1970) else {
                    return self.finishWaiters(NSError(domain: "jvm", code: 3, userInfo: [NSLocalizedDescriptionKey: "restart limit"]))
                }
                self.apply(.startRequested)
            }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        queue.async { self.apply(.stopRequested); call.resolve(Surface.status(self.lifecycle.state, heapMB: self.heapMB, launchId: self.launchId, detail: self.startFailure, serverVersion: self.serverVersion, maxCalls: self.maxCalls)) }
    }

    @objc func status(_ call: CAPPluginCall) {
        queue.async { call.resolve(Surface.status(self.lifecycle.state, heapMB: self.heapMB, launchId: self.launchId, detail: self.startFailure, serverVersion: self.serverVersion, maxCalls: self.maxCalls)) }
    }

    /// `{ pkg, sourceKey?, method, args (array), timeoutMs, key }` resolves `{ value }` (untrusted JSON) or rejects with the protocol code.
    @objc func call(_ call: CAPPluginCall) {
        guard let pkg = call.getString("pkg"), let method = call.getString("method"), let timeout = call.getInt("timeoutMs") else {
            return call.reject("pkg, method and timeoutMs are required", "bad_request")
        }
        let args = call.getArray("args") ?? []
        let sourceKey = call.getString("sourceKey")
        queue.async {
            guard let handler = self.handler else { return call.reject("jar not running", "internal") }
            var done = false
            var rpcId: String?
            let finish: (Result<Data, RpcError>) -> Void = { result in
                guard !done else { return }
                done = true
                if let key = call.getString("key") { self.calls[key] = nil }
                if let rid = rpcId { self.callWaits[rid] = nil; self.stopTimerIfIdle() }
                switch result {
                case .success(let data): call.resolve(["value": (try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed)) ?? NSNull()])
                case .failure(let e): let m = Surface.error(e); call.reject(m.message, m.code)
                }
            }
            rpcId = handler.call(pkg: pkg, sourceKey: sourceKey, method: method, args: args, timeoutMs: timeout, completion: finish)
            guard let id = rpcId else { return }
            if let key = call.getString("key") { self.calls[key] = id }
            // The host's own deadline, in case the jar never answers (the call's timeout plus 5 s of work). The time of a challenge solve
            // does not count (`CallDeadline`): the clock stops between web.opened and web.done.
            self.callWaits[id] = CallWait(deadline: CallDeadline(startedAt: self.monotonic(), timeoutMs: timeout), fail: { finish(.failure($0)) })
            self.ensureTimer()
        }
    }

    private var calls: [String: String] = [:]

    // MARK: APK loads in flight (deadline, progress, background time)

    private struct ActiveLoad {
        let pkg: String
        var deadline: LoadDeadline
        let fail: (RpcError) -> Void
    }
    private var loads: [String: ActiveLoad] = [:]
    private var loadTimer: DispatchSourceTimer?
    /// Set while the app is in the background; the checks wait until it is back (a frozen app made no progress).
    private var backgroundedAt: Double?
    /// Only touched on the main queue.
    private var backgroundTask = UIBackgroundTaskIdentifier.invalid

    /// A clock that does not move while the device sleeps, so a long wait is measured by awake time.
    private func monotonic() -> Double { ProcessInfo.processInfo.systemUptime }

    private struct CallWait {
        var deadline: CallDeadline
        let fail: (RpcError) -> Void
    }
    private var callWaits: [String: CallWait] = [:]

    private func ensureTimer() {
        guard loadTimer == nil else { return }
        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now() + 1, repeating: 1)
        t.setEventHandler { [weak self] in self?.checkLoadDeadlines() }
        t.resume()
        loadTimer = t
    }

    private func stopTimerIfIdle() {
        if loads.isEmpty && callWaits.isEmpty { loadTimer?.cancel(); loadTimer = nil }
    }

    /// A challenge solve began or ended for a call: its deadline stops and starts, and JS is told (core pauses its own clock the same way).
    private func solveState(_ s: SolveState) {
        let now = monotonic()
        if var wait = callWaits[s.callId] {
            if s.state == .started { wait.deadline.solveStarted(at: now) } else { wait.deadline.solveEnded(at: now) }
            callWaits[s.callId] = wait
        }
        guard let key = calls.first(where: { $0.value == s.callId })?.key else { return }
        let name = s.state == .started ? "started" : "ended"
        jvmLog("[JvmServer] solve \(name)")
        notifyListeners("solveState", data: ["key": key, "state": name])
    }

    private func loadsChanged() {
        if loads.isEmpty {
            stopTimerIfIdle()
            endBackgroundTask()
            return
        }
        if backgroundedAt != nil { beginBackgroundTask() }
        ensureTimer()
    }

    private func checkLoadDeadlines() {
        guard backgroundedAt == nil else { return } // frozen or about to be: nothing to judge until the app is back
        let now = monotonic()
        for (id, load) in loads {
            let state = load.deadline.state(at: now)
            guard state != .running else { continue }
            jvmLog("[JvmServer] waiter timed out id=\(id) type=apk.load reason=\(state == .hardTimeout ? "deadline" : "no-progress")")
            handler?.cancel(id: id)
            load.fail(RpcError(code: "timeout", message: state == .hardTimeout ? "host deadline" : "no progress from the extension runtime"))
        }
        for (id, wait) in callWaits where wait.deadline.expired(at: now) {
            jvmLog("[JvmServer] waiter timed out id=\(id) type=rpc.call")
            handler?.cancel(id: id)
            wait.fail(RpcError(code: "timeout", message: "host deadline"))
        }
    }

    private func loadProgress(_ p: LoadProgress) {
        guard var load = loads[p.id] else { return }
        load.deadline.progress(at: monotonic())
        loads[p.id] = load
        notifyListeners("loadProgress", data: ["pkg": load.pkg, "step": p.step, "elapsedMs": p.elapsedMs])
    }

    private func appWentToBackground() {
        backgroundedAt = monotonic()
        if !loads.isEmpty { beginBackgroundTask() }
    }

    private func appCameBack() {
        if let since = backgroundedAt {
            let away = monotonic() - since
            let now = monotonic()
            for id in Array(loads.keys) { loads[id]?.deadline.skipSuspended(away, now: now) }
            backgroundedAt = nil
        }
        endBackgroundTask()
    }

    /// iOS gives a few seconds to finish work after the app leaves the screen. When that time is up the system may freeze
    /// the app: the load then simply stands still and goes on when the app is back (the time away is not counted by the host).
    private func beginBackgroundTask() {
        DispatchQueue.main.async {
            guard self.backgroundTask == .invalid else { return }
            self.backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "jvm-load") { [weak self] in
                jvmLog("[JvmServer] background time ran out during a load; the system may freeze the app until it is opened again")
                self?.endBackgroundTaskNow()
            }
        }
    }

    private func endBackgroundTask() { DispatchQueue.main.async { self.endBackgroundTaskNow() } }

    private func endBackgroundTaskNow() {
        guard backgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
    }

    @objc func cancel(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { return call.reject("key is required", "bad_request") }
        queue.async {
            if let id = self.calls.removeValue(forKey: key) { self.handler?.cancel(id: id) }
            call.resolve()
        }
    }

    /// JS calls this after core stored the cookies of a solve; the jar is then told `web.done`.
    @objc func webSolvedAck(_ call: CAPPluginCall) {
        guard let callId = call.getString("callId") else { return call.reject("callId is required", "bad_request") }
        queue.async { self.solvedWaiting.removeValue(forKey: callId)?(); call.resolve() }
    }

    // MARK: APK install (needs device)

    /// Largest APK the host copies into the shared folder (the jar enforces its own limit too).
    static let maxNetBodyBytes = 16 * 1024 * 1024
    static let maxApkBytes = 128 * 1024 * 1024

    /// `{ path (app-relative), sha256, pkg }` resolves `{ value }`: what the jar reports about the APK. The copy in the
    /// shared folder is deleted afterwards, whatever the outcome; the jar has the bytes by then.
    @objc func installApk(_ call: CAPPluginCall) {
        guard let path = call.getString("path"), let sha = call.getString("sha256"), let pkg = call.getString("pkg") else {
            return call.reject("path, sha256 and pkg are required", "bad_request")
        }
        guard let source = DevicePlugin.resolve(path) else { return call.reject("path escapes the storage root", "bad_request") }
        queue.async {
            guard let handler = self.handler, handler.isReady, let root = self.ioDir else { return call.reject("jar not running", "internal") }
            let name: String
            do { name = try JvmIoFolder.copyIn(from: source, root: root, maxBytes: Self.maxApkBytes) } catch JvmIoError.tooLarge {
                return call.reject("APK too large", "too_large")
            } catch JvmIoError.notFound {
                return call.reject("APK not found", "not_found")
            } catch { return call.reject("could not stage the APK", "internal") }
            var done = false
            var loadId: String?
            let finish: (Result<Data, RpcError>) -> Void = { result in
                guard !done else { return }
                done = true
                JvmIoFolder.remove(name: name, root: root)
                if let loadId { self.loads[loadId] = nil; self.loadsChanged() }
                switch result {
                case .success(let data): call.resolve(["value": (try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed)) ?? NSNull()])
                case .failure(let e): let m = Surface.error(e); call.reject(m.message, m.code)
                }
            }
            // The first load of a big extension converts its code in pure CPU: the load gets its own, longer budget. The jar is
            // told the budget; the host waits that long plus a few seconds, judged by awake time and by progress reports.
            let timeoutMs = LoadDeadline.clampedTimeoutMs(call.getInt("timeoutMs") ?? HostFrameHandler.loadTimeoutMs)
            guard let id = handler.loadApk(pkg: pkg, file: name, sha256: sha, timeoutMs: timeoutMs, completion: finish) else { return }
            loadId = id
            self.loads[id] = ActiveLoad(pkg: pkg, deadline: LoadDeadline(startedAt: self.monotonic(), timeoutMs: timeoutMs), fail: { finish(.failure($0)) })
            self.loadsChanged()
        }
    }

    /// `{ path (app-relative) }` resolves `{ value }`: the facts the jar verified, without loading the APK. Same staging
    /// as `installApk`; the copy is deleted whatever the outcome.
    @objc func inspectApk(_ call: CAPPluginCall) {
        guard let path = call.getString("path") else { return call.reject("path is required", "bad_request") }
        guard let source = DevicePlugin.resolve(path) else { return call.reject("path escapes the storage root", "bad_request") }
        queue.async {
            guard let handler = self.handler, handler.isReady, let root = self.ioDir else { return call.reject("jar not running", "internal") }
            let name: String
            do { name = try JvmIoFolder.copyIn(from: source, root: root, maxBytes: Self.maxApkBytes) } catch JvmIoError.tooLarge {
                return call.reject("APK too large", "too_large")
            } catch JvmIoError.notFound {
                return call.reject("APK not found", "not_found")
            } catch { return call.reject("could not stage the APK", "internal") }
            var done = false
            let finish: (Result<Data, RpcError>) -> Void = { result in
                guard !done else { return }
                done = true
                JvmIoFolder.remove(name: name, root: root)
                switch result {
                case .success(let data): call.resolve(["value": (try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed)) ?? NSNull()])
                case .failure(let e): let m = Surface.error(e); call.reject(m.message, m.code)
                }
            }
            guard let id = handler.inspectApk(file: name, completion: finish) else { return }
            self.queue.asyncAfter(deadline: .now() + .milliseconds(HostFrameHandler.hostDeadlineMs(forJarTimeoutMs: HostFrameHandler.maxTimeoutMs))) {
                if !done { jvmLog("[JvmServer] waiter timed out id=\(id) type=apk.inspect") }
                finish(.failure(RpcError(code: "timeout", message: "host deadline")))
            }
        }
    }

    @objc func uninstallApk(_ call: CAPPluginCall) {
        guard let pkg = call.getString("pkg") else { return call.reject("pkg is required", "bad_request") }
        queue.async {
            guard let handler = self.handler, handler.isReady else { return call.resolve() } // nothing is loaded when the jar is not running
            handler.unloadApk(pkg: pkg) { result in
                switch result {
                case .success: call.resolve()
                case .failure(let e): let m = Surface.error(e); call.reject(m.message, m.code)
                }
            }
        }
    }

    // MARK: Network relay (J2.3; needs device)

    /// JS turns the relay on once core's network handler is installed, and off when it is removed.
    @objc func netHandler(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        queue.async {
            self.netEnabled = enabled
            if !enabled { self.failAllNet("network relay is off") }
            call.resolve()
        }
    }

    @objc func netReply(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let status = call.getInt("status"), let finalUrl = call.getString("finalUrl") else {
            return call.reject("id, status and finalUrl are required", "bad_request")
        }
        let headers: [[String]] = (call.getArray("headers") ?? []).compactMap { ($0 as? [Any])?.compactMap { $0 as? String } }
        let b64 = call.getString("bodyB64") ?? ""
        let bodyPath = call.getString("bodyPath")
        queue.async {
            defer { call.resolve() }
            // A body core wrote to `jvm-net/<name>` in app storage: it is handed to the jar through the shared folder and the
            // original is deleted whatever happens (also when the jar already gave up).
            let source = bodyPath.flatMap { $0.hasPrefix("jvm-net/") ? DevicePlugin.resolve($0) : nil }
            defer { if let source { try? FileManager.default.removeItem(at: source) } }
            guard let reply = self.netWaiting.removeValue(forKey: id) else { return } // aborted or already answered
            if bodyPath != nil {
                guard let source, let root = self.ioDir else { return reply(.failure(code: "internal", message: "bad body path")) }
                do {
                    let name = try JvmIoFolder.copyIn(from: source, root: root, maxBytes: Self.maxNetBodyBytes)
                    let size = (try? FileManager.default.attributesOfItem(atPath: source.path)[.size] as? Int) ?? 0
                    return reply(.response(status: status, headers: headers, finalUrl: finalUrl, bodyFile: name, bytes: size))
                } catch { return reply(.failure(code: "too_large", message: "could not hand over the body")) }
            }
            if b64.isEmpty { return reply(.response(status: status, headers: headers, finalUrl: finalUrl, bodyFile: nil, bytes: 0)) }
            if b64.utf8.count / 4 * 3 <= HostFrameHandler.maxInlineBodyBytes {
                return reply(.inline(status: status, headers: headers, finalUrl: finalUrl, bodyBase64: b64))
            }
            // Larger bodies travel as a file in the shared folder; the jar deletes it after reading.
            guard let root = self.ioDir, let data = Data(base64Encoded: b64) else { return reply(.failure(code: "internal", message: "bad body")) }
            do {
                let name = try JvmIoFolder.write(data, root: root)
                reply(.response(status: status, headers: headers, finalUrl: finalUrl, bodyFile: name, bytes: data.count))
            } catch { reply(.failure(code: "internal", message: "could not store the body")) }
        }
    }

    /// `{ file (a plain name in the shared folder), to (app-relative path) }` moves a file the jar wrote (an image) into app
    /// storage, where core's file port can read it. The jar never learns the path.
    @objc func takeFile(_ call: CAPPluginCall) {
        guard let file = call.getString("file"), let to = call.getString("to"), let destination = DevicePlugin.resolve(to) else {
            return call.reject("file and a valid app-relative target are required", "bad_request")
        }
        queue.async {
            guard let root = self.ioDir else { return call.reject("jar not running", "internal") }
            do {
                try JvmIoFolder.move(name: file, root: root, to: destination)
                call.resolve()
            } catch JvmIoError.unsafeName { call.reject("not a plain file name", "bad_request") } catch { call.reject("could not take the file", "internal") }
        }
    }

    /// `{ text }`: a line from the JS side of the channel for the diagnostics file (scrubbed there as well).
    @objc func log(_ call: CAPPluginCall) {
        if let text = call.getString("text") { jvmLog(text) }
        call.resolve()
    }

    /// `{ lines? }` resolves `{ text }`: the newest lines of the diagnostics file (200 by default, 1000 at most), oldest first.
    @objc func readLog(_ call: CAPPluginCall) {
        let count = min(max(call.getInt("lines") ?? 200, 1), 1000)
        call.resolve(["text": jvmLogFile.lines(last: count).joined(separator: "\n")])
    }

    @objc func netFail(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let code = call.getString("code") else { return call.reject("id and code are required", "bad_request") }
        let message = String((call.getString("message") ?? "").prefix(200))
        queue.async {
            self.netWaiting.removeValue(forKey: id)?(.failure(code: code, message: message))
            call.resolve()
        }
    }

    private func failAllNet(_ message: String) {
        let all = netWaiting
        netWaiting = [:]
        for (_, reply) in all { reply(.failure(code: "blocked", message: message)) }
    }

    private func relayNet(_ req: JvmNetRequest, _ reply: @escaping (NetOutcome) -> Void) {
        guard netEnabled else { return reply(.failure(code: "blocked", message: "network relay is off")) }
        guard let key = calls.first(where: { $0.value == req.callId })?.key else { return reply(.failure(code: "blocked", message: "unknown call")) }
        var payload: [String: Any] = ["id": req.id, "key": key, "method": req.method, "url": req.url, "headers": req.headers, "timeoutMs": req.timeoutMs]
        if let b64 = req.bodyBase64 {
            payload["bodyB64"] = b64
        } else if let file = req.bodyFile {
            guard let root = ioDir else { return reply(.failure(code: "internal", message: "no io folder")) }
            do {
                // The jar deletes its own request-body file when the request ends.
                payload["bodyB64"] = try JvmIoFolder.read(name: file, root: root, maxBytes: HostFrameHandler.maxRequestBodyBytes).base64EncodedString()
            } catch JvmIoError.tooLarge {
                return reply(.failure(code: "too_large", message: "request body over 2 MiB"))
            } catch {
                return reply(.failure(code: "blocked", message: "request body file not readable"))
            }
        }
        netWaiting[req.id] = reply
        notifyListeners("netRequest", data: payload)
    }

    // MARK: Extension WebView (J7.1; needs device)

    private func makeWebHooks() -> WebHooks {
        WebHooks(
            expectedUserAgent: ExtWebPolicy.hostUserAgent,
            open: { [weak self] request, done in
                DispatchQueue.main.async { self?.presentWebView(request, done: { r in self?.queue.async { done(r) } }) }
            },
            cancel: { [weak self] viewId in DispatchQueue.main.async { self?.dismissWebView(viewId) } },
            solved: { [weak self] solved, done in
                // Called on `queue`. Core answers through `webSolvedAck`; until then the jar is not told `web.done`.
                guard let self else { return }
                self.solvedWaiting[solved.callId] = done
                let key = self.calls.first(where: { $0.value == solved.callId })?.key
                jvmLog("[JvmServer] web.solved to core key=\(key == nil ? "none" : "known") cookies=\(solved.cookies.count)")
                self.notifyListeners(Surface.webSolvedEvent, data: Surface.solved(solved, key: key))
            },
            afterDelay: { [weak self] seconds, fire in self?.queue.asyncAfter(deadline: .now() + seconds) { fire() } })
    }

    private func presentWebView(_ request: WebOpenRequest, done: @escaping (WebSolveResult) -> Void) {
        guard let host = bridge?.viewController else { return done(.failed(code: "internal")) }
        let controller = ExtWebViewController(
            url: request.url, userAgent: request.userAgent, timeoutMs: request.timeoutMs, escalateAfter: request.escalateAfter,
            onEscalate: { [weak self] controller in self?.escalateWebView(controller) }
        ) { [weak self] result in
            self?.dismissWebView(request.viewId)
            switch result.outcome {
            case .solved: done(result.passed ? .passed(url: request.url, cookies: result.cookies) : .solved(url: request.url, cookies: result.cookies))
            case .failed(let code): done(.failed(code: code))
            }
        }
        guard let controller else { return done(.failed(code: "blocked")) }
        webControllers[request.viewId] = controller
        if request.visible {
            host.present(UINavigationController(rootViewController: controller), animated: true)
        } else {
            // Hidden, but really there: full size, almost transparent, below everything, in the window, not touchable. A web view with
            // no size or outside the window has its timers and animation frames held back, which stalls a challenge page.
            host.addChild(controller)
            controller.view.frame = host.view.bounds
            controller.view.alpha = 0.01
            controller.view.isUserInteractionEnabled = false
            host.view.insertSubview(controller.view, at: 0)
            controller.didMove(toParent: host)
        }
    }

    /// The host's decision, after a few seconds without a clearance cookie: the same web view, with its page as it is, is shown to
    /// the person as a sheet ("Verifying <site>"), so an interactive challenge can be completed. It closes by itself when it is solved.
    private func escalateWebView(_ controller: ExtWebViewController) {
        guard let host = bridge?.viewController, controller.navigationController == nil, controller.parent != nil else { return }
        controller.willMove(toParent: nil)
        controller.view.removeFromSuperview()
        controller.removeFromParent()
        controller.view.alpha = 1
        controller.view.isUserInteractionEnabled = true
        host.present(UINavigationController(rootViewController: controller), animated: true)
    }

    private func dismissWebView(_ viewId: String) {
        guard let controller = webControllers.removeValue(forKey: viewId) else { return }
        if let nav = controller.navigationController { nav.dismiss(animated: true) }
        else { controller.willMove(toParent: nil); controller.view.removeFromSuperview(); controller.removeFromParent() }
    }

    // MARK: Lifecycle actions (all on `queue`)

    private func apply(_ event: JvmLifecycle.Event) {
        for action in lifecycle.handle(event) { run(action) }
    }

    private func run(_ action: JvmLifecycle.Action) {
        switch action {
        case .startJvm: launch()
        case .sendShutdown: requestShutdown()
        case .failPending(let code):
            handler?.connectionClosed()
            handler = nil
            calls = [:]
            failAllNet("jvm stopped")
            teardownSocket()
            if code == "internal" { finishWaiters(NSError(domain: "jvm", code: 4, userInfo: [NSLocalizedDescriptionKey: startFailure ?? "jvm stopped"])) }
        case .trimMemory:
            // A memory warning: the jar drops caches and collects; the VM keeps running (it cannot be created again in this process).
            jvmLog("[JvmServer] memory warning: asking the jar to trim")
            handler?.trimMemory()
        case .reportRestartNeeded: finishWaiters(Self.restartNeededError(startFailure))
        case .reconnect: beginReconnect()
        }
    }

    /// The VM was stopped or lost and cannot be created again inside this process: plain words for the person, code `RESTART_NEEDED`.
    static let restartNeededMessage = "Close and reopen Ostrel to use Android extensions."
    static func restartNeededError(_ detail: String?) -> NSError {
        NSError(domain: "jvm", code: 1, userInfo: [NSLocalizedDescriptionKey: detail ?? restartNeededMessage])
    }
    static func isRestartNeeded(_ error: Error) -> Bool {
        let e = error as NSError
        return e.domain == "jvm" && e.code == 1
    }

    private func finishWaiters(_ error: Error?) {
        let w = startWaiters
        startWaiters = []
        w.forEach { $0(error) }
    }

    private func requestShutdown() {
        // Protocol section 7: `shutdown`, the jar answers `bye`, then the host closes. No answer in 5 s: close anyway.
        if let data = try? JSONSerialization.data(withJSONObject: ["v": 1, "t": "shutdown", "id": "shutdown"]) {
            socket?.send(.string(String(decoding: data, as: UTF8.self))) { _ in }
        }
        queue.asyncAfter(deadline: .now() + 5) { [weak self] in self?.apply(.shutdownComplete) }
    }

    private func teardownSocket() {
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        session?.invalidateAndCancel()
        session = nil
    }

    // MARK: Restoring a lost connection

    /// The jar is still running; the connection to it was lost. Ask for a new one with the resume secret, a few times.
    private func beginReconnect() {
        reconnectAttempt = 0
        openReconnect()
    }

    private func openReconnect() {
        guard lifecycle.state == .reconnecting, let port = jvmPort, let secret = resumeSecret else { return apply(.reconnectFailed) }
        jvmLog("[JvmServer] connection lost: reconnecting (try \(reconnectAttempt + 1) of \(Self.maxReconnectAttempts))")
        reconnectDeadline?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + .seconds(Self.reconnectAnswerSeconds))
        timer.setEventHandler { [weak self] in self?.reconnectAttemptFailed("no answer") }
        timer.resume()
        reconnectDeadline = timer
        openSocket(port: port, bearer: secret.value, resumeHash: nil) { [weak self] in self?.apply(.reconnectFailed) }
    }

    private func reconnectAttemptFailed(_ why: String) {
        guard lifecycle.state == .reconnecting else { return }
        reconnectDeadline?.cancel()
        reconnectDeadline = nil
        handler = nil
        teardownSocket()
        reconnectAttempt += 1
        if reconnectAttempt >= Self.maxReconnectAttempts {
            jvmLog("[JvmServer] reconnect failed: \(why); the app has to be reopened")
            return apply(.reconnectFailed)
        }
        let delay = Self.reconnectDelays[min(reconnectAttempt - 1, Self.reconnectDelays.count - 1)]
        queue.asyncAfter(deadline: .now() + delay) { [weak self] in self?.openReconnect() }
    }

    private func reconnectSucceeded(_ handler: HostFrameHandler) {
        reconnectDeadline?.cancel()
        reconnectDeadline = nil
        maxCalls = handler.maxCalls
        jvmLog("[JvmServer] reconnected after \(reconnectAttempt + 1) \(reconnectAttempt == 0 ? "try" : "tries")")
        apply(.reconnected)
        finishWaiters(nil)
    }

    /// The app came back to the front: a connection iOS dropped while it was suspended shows up here, before the next call needs it.
    private func probeConnection() {
        guard lifecycle.state == .running, let socket, !probing else { return }
        probing = true
        probeId += 1
        let id = probeId
        socket.sendPing { [weak self] error in
            self?.queue.async {
                guard let self, self.probing, self.probeId == id else { return }
                self.probing = false
                if error != nil, self.lifecycle.state == .running { jvmLog("[JvmServer] connection check failed after the app came back"); self.apply(.connectionLost) }
            }
        }
        queue.asyncAfter(deadline: .now() + .seconds(Self.probeSeconds)) { [weak self] in
            guard let self, self.probing, self.probeId == id else { return }
            self.probing = false
            if self.lifecycle.state == .running { jvmLog("[JvmServer] connection check timed out after the app came back"); self.apply(.connectionLost) }
        }
    }

    // MARK: Launch and transport

    /// Records why a start failed (status detail, error of `start`, log) and moves the lifecycle on. `vmCreated` is true once
    /// the VM exists: it cannot be created again in this process, so the lifecycle asks for a relaunch of the app instead.
    private func failStart(_ reason: JvmStartReason, vmCreated: Bool = false) {
        jvmLog("[JvmServer] start failed: \(reason.message)")
        startFailure = reason.message
        // A start that never became ready is not a restart: it must not use up the allowance and lock the next attempt out.
        limiter.refundLast()
        startDeadline?.cancel()
        startDeadline = nil
        apply(vmCreated ? .connectionLost : .startFailed)
    }

    private func armStartDeadline() {
        startDeadline?.cancel()
        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now() + .seconds(Self.startDeadlineSeconds))
        t.setEventHandler { [weak self] in
            guard let self, self.lifecycle.state == .starting else { return }
            self.failStart(.noReady, vmCreated: true)
        }
        t.resume()
        startDeadline = t
    }

    private func launch() {
        startFailure = nil
        launchId = UUID().uuidString
        let library = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0]
        launchStartedAt = Date()
        jvmLog("[JvmServer] launching: launcher registered \(JvmLauncherRegistry.launcher == nil ? "no" : "yes"), runtime embedded \(Surface.runtimeEmbedded() ? "yes" : "no"), heap \(heapMB) MB")
        let prepared: JvmPreparedLaunch
        switch JvmStarter.prepare(launcher: JvmLauncherRegistry.launcher, runtimeEmbedded: Surface.runtimeEmbedded(), library: library, resourcePath: Bundle.main.resourcePath, heapMB: heapMB) {
        case .failure(let reason): return failStart(reason)
        case .success(let p): prepared = p
        }
        resumeSecret = LaunchToken.generate()
        guard let launcher = JvmLauncherRegistry.launcher else { return failStart(.noLauncher) }
        ioDir = prepared.paths.io // the jar's shared folder is `<dataDir>/jvm-io`; takeFile and bodyPath use this one
        armStartDeadline()
        let thread = Thread { [weak self] in
            switch JvmStarter.bringUp(prepared, launcher: launcher) {
            case .success(let port): self?.queue.async { self?.connect(port: port, token: prepared.token, ioDir: prepared.paths.io) }
            case .failure(let reason): self?.queue.async { self?.failStart(reason, vmCreated: { if case .bridgeStartFailed = reason { return true } else { return false } }()) }
            }
        }
        thread.stackSize = 16 * 1024 * 1024
        thread.name = "jvm"
        thread.start()
    }

    private func connect(port: Int, token: LaunchToken, ioDir: URL) {
        jvmPort = port
        // The first connection is authenticated by the launch token and tells the jar the hash of the resume secret.
        openSocket(port: port, bearer: token.value, resumeHash: resumeSecret?.sha256Hex) { [weak self] in self?.failStart(.upgradeFailed("bad address"), vmCreated: true) }
    }

    /// Opens the loopback socket (first connection or a resume) with a fresh frame handler, and starts reading.
    private func openSocket(port: Int, bearer: String, resumeHash: String?, badAddress: () -> Void) {
        guard let url = URL(string: "ws://127.0.0.1:\(port)\(LoopbackUpgradeValidator.path)") else { return badAddress() }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
        if let resumeHash { request.setValue(resumeHash, forHTTPHeaderField: "X-Ostrel-Resume") }
        let session = URLSession(configuration: .ephemeral)
        let socket = session.webSocketTask(with: request)
        self.session = session
        self.socket = socket
        let handler = HostFrameHandler(
            send: { [weak self] data in self?.socket?.send(.string(String(decoding: data, as: UTF8.self))) { _ in } },
            close: { [weak self] _ in
                self?.queue.async {
                    if self?.lifecycle.state == .starting, self?.startFailure == nil { self?.startFailure = JvmStartReason.connectionLost.message }
                    self?.apply(.connectionLost)
                }
            },
            // Fail closed until the gateway policy lands (J6.1): the jar gets `blocked`, never a direct connection.
            // Runs on `queue`. Fails closed unless core's handler is installed (`netHandler`), so the jar never gets a
            // direct connection and never reaches a real network except through core's gateway.
            net: { [weak self] req, reply in self?.relayNet(req, reply) ?? reply(.failure(code: "internal", message: "plugin gone")) },
            netAbort: { [weak self] id in
                self?.netWaiting[id] = nil
                self?.notifyListeners("netAbort", data: ["id": id])
            },
            web: makeWebHooks(),
            log: { jvmLog($0) })
        handler.onLoadProgress = { [weak self] in self?.loadProgress($0) }
        handler.onSolveState = { [weak self] in self?.solveState($0) }
        self.handler = handler
        socket.resume()
        handler.start()
        receiveLoop(socket: socket, handler: handler)
    }

    private func receiveLoop(socket: URLSessionWebSocketTask, handler: HostFrameHandler) {
        socket.receive { [weak self] result in
            guard let self else { return }
            self.queue.async {
                guard self.socket === socket else { return }
                switch result {
                case .failure(let error):
                    if self.lifecycle.state == .starting {
                        let status = (socket.response as? HTTPURLResponse).map { "HTTP \($0.statusCode)" } ?? error.localizedDescription
                        self.failStart(.upgradeFailed(status), vmCreated: true)
                    } else if self.lifecycle.state == .reconnecting {
                        let status = (socket.response as? HTTPURLResponse).map { "HTTP \($0.statusCode)" } ?? "closed"
                        self.reconnectAttemptFailed(status)
                    } else { self.apply(self.lifecycle.state == .stopping ? .shutdownComplete : .connectionLost) }
                case .success(let message):
                    if case .string(let s) = message { handler.receive(Data(s.utf8)) }
                    else {
                        if self.lifecycle.state == .starting, self.startFailure == nil { self.startFailure = JvmStartReason.connectionLost.message }
                        self.apply(.connectionLost)
                    }
                    if handler.isReady, self.lifecycle.state == .starting { self.startDeadline?.cancel(); self.startDeadline = nil; self.startFailure = nil; self.serverVersion = handler.serverVersion; self.maxCalls = handler.maxCalls; jvmLog("[JvmServer] ready after \(Int(Date().timeIntervalSince(self.launchStartedAt) * 1000)) ms"); self.apply(.ready); self.finishWaiters(nil) }
                    if handler.isReady, self.lifecycle.state == .reconnecting { self.reconnectSucceeded(handler) }
                    if handler.overloadedSeen { handler.clearOverloaded(); self.apply(.overloaded) }
                    self.receiveLoop(socket: socket, handler: handler)
                }
            }
        }
    }
}
