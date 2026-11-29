import Foundation
import Capacitor
import UIKit
import os
import MachO

/// Creates the JVM. The production implementation (JNI_CreateJavaVM and EmbeddedBridge.start, in Objective-C) is
/// registered at launch by the native shim; it is NOT part of this file so the plugin compiles without the runtime.
/// Called on a dedicated thread with a 16 MB stack. Returns the bridge to call `start(port:dataDir:token:)` on.
public protocol JvmHostLauncher {
    func createVM(options: JvmLaunchOptions) throws -> JvmBridge
}

public enum JvmLauncherRegistry {
    public static var launcher: JvmHostLauncher?
}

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
    ]

    /// The only place that knows the JSON shapes crossing the Capacitor boundary.
    enum Surface {
        static func status(_ state: JvmLifecycle.State, heapMB: Int) -> [String: Any] {
            JvmStatusReport.make(state: state, snapshot: JvmRuntimeSnapshot(
                runtimeEmbedded: runtimeEmbedded(), footprintMB: footprintMB(), availableMB: availableMB(), heapSettingMB: heapMB))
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
        static func solved(_ s: WebSolved) -> [String: Any] {
            ["callId": s.callId, "sourceKey": s.sourceKey as Any, "url": s.url,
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
    private var backgroundTimer: DispatchSourceTimer?
    private var startWaiters: [(Error?) -> Void] = []
    private var heapMB = JvmLaunchOptions.resolveHeap(stored: UserDefaults.standard.object(forKey: "ostrel.jvm.heapMB") as? Int)
    private var observers: [NSObjectProtocol] = []
    private var webControllers: [String: ExtWebViewController] = [:]
    private var solvedWaiting: [String: () -> Void] = [:]

    public override func load() {
        let nc = NotificationCenter.default
        func on(_ name: Notification.Name, _ event: JvmLifecycle.Event) {
            observers.append(nc.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in self?.queue.async { self?.apply(event) } })
        }
        on(UIApplication.didReceiveMemoryWarningNotification, .memoryWarning)
        on(UIApplication.didEnterBackgroundNotification, .enteredBackground)
        on(UIApplication.willEnterForegroundNotification, .enteredForeground)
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
                if let error { call.reject(error.localizedDescription, "START_FAILED") } else { call.resolve(Surface.status(self.lifecycle.state, heapMB: self.heapMB)) }
            }
            switch self.lifecycle.state {
            case .running: self.finishWaiters(nil)
            case .starting: break
            case .needsRelaunch: self.finishWaiters(NSError(domain: "jvm", code: 1, userInfo: [NSLocalizedDescriptionKey: "restart_needed"]))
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
        queue.async { self.handler != nil ? self.requestShutdown() : (); call.resolve(Surface.status(self.lifecycle.state, heapMB: self.heapMB)) }
    }

    @objc func status(_ call: CAPPluginCall) {
        queue.async { call.resolve(Surface.status(self.lifecycle.state, heapMB: self.heapMB)) }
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
                switch result {
                case .success(let data): call.resolve(["value": (try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed)) ?? NSNull()])
                case .failure(let e): let m = Surface.error(e); call.reject(m.message, m.code)
                }
            }
            rpcId = handler.call(pkg: pkg, sourceKey: sourceKey, method: method, args: args, timeoutMs: timeout, completion: finish)
            guard let id = rpcId else { return }
            if let key = call.getString("key") { self.calls[key] = id }
            // The host's own deadline, in case the jar never answers (jar timeout + 5 s).
            self.queue.asyncAfter(deadline: .now() + .milliseconds(HostFrameHandler.hostDeadlineMs(forJarTimeoutMs: timeout))) {
                if !done { handler.cancel(id: id); finish(.failure(RpcError(code: "timeout", message: "host deadline"))) }
            }
        }
    }

    private var calls: [String: String] = [:]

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
                self.notifyListeners(Surface.webSolvedEvent, data: Surface.solved(solved))
            },
            afterDelay: { [weak self] seconds, fire in self?.queue.asyncAfter(deadline: .now() + seconds) { fire() } })
    }

    private func presentWebView(_ request: WebOpenRequest, done: @escaping (WebSolveResult) -> Void) {
        guard let host = bridge?.viewController else { return done(.failed(code: "internal")) }
        let controller = ExtWebViewController(url: request.url, userAgent: request.userAgent, timeoutMs: request.timeoutMs) { [weak self] result in
            self?.dismissWebView(request.viewId)
            switch result.outcome {
            case .solved: done(.solved(url: request.url, cookies: result.cookies))
            case .failed(let code): done(.failed(code: code))
            }
        }
        guard let controller else { return done(.failed(code: "blocked")) }
        webControllers[request.viewId] = controller
        if request.visible {
            let nav = UINavigationController(rootViewController: controller)
            host.present(nav, animated: true)
        } else {
            // Hidden: still in the view tree (a WKWebView outside a window may not run), but tiny and transparent.
            host.addChild(controller)
            controller.view.frame = CGRect(x: 0, y: 0, width: 1, height: 1)
            controller.view.alpha = 0.01
            controller.view.isUserInteractionEnabled = false
            host.view.addSubview(controller.view)
            controller.didMove(toParent: host)
        }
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
            teardownSocket()
            if code == "internal" { finishWaiters(NSError(domain: "jvm", code: 4, userInfo: [NSLocalizedDescriptionKey: "jvm stopped"])) }
        case .scheduleBackgroundTimer(let seconds):
            backgroundTimer?.cancel()
            let t = DispatchSource.makeTimerSource(queue: queue)
            t.schedule(deadline: .now() + .seconds(seconds))
            t.setEventHandler { [weak self] in self?.apply(.backgroundTimerFired) }
            t.resume()
            backgroundTimer = t
        case .cancelBackgroundTimer: backgroundTimer?.cancel(); backgroundTimer = nil
        case .reportRestartNeeded: finishWaiters(NSError(domain: "jvm", code: 1, userInfo: [NSLocalizedDescriptionKey: "restart_needed"]))
        }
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

    // MARK: Launch and transport

    private func launch() {
        guard let launcher = JvmLauncherRegistry.launcher else { return apply(.startFailed) }
        guard let token = LaunchToken.generate(random: LaunchToken.systemRandom) else { return apply(.startFailed) }
        let fm = FileManager.default
        let support = fm.urls(for: .libraryDirectory, in: .userDomainMask)[0].appendingPathComponent("Application Support/ostrel", isDirectory: true)
        let dirs = ["jvm-tmp", "jvm-home", "jvm-data", "jvm-io"].map { support.appendingPathComponent($0, isDirectory: true) }
        for d in dirs { try? fm.createDirectory(at: d, withIntermediateDirectories: true) }
        // Leftover io files from a previous launch are reaped on start (protocol section 5).
        if let left = try? fm.contentsOfDirectory(atPath: dirs[3].path) { for f in left { try? fm.removeItem(at: dirs[3].appendingPathComponent(f)) } }
        guard let resources = Bundle.main.resourcePath,
              let options = JvmLaunchOptions.validated(
                resourcePath: resources, runtimeLibPath: resources + "/Frameworks/OpenJDKRuntime.framework/lib",
                tmpDir: dirs[0].path, homeDir: dirs[1].path, maxHeapMB: heapMB) else { return apply(.startFailed) }
        let dataDir = dirs[2].path
        let thread = Thread { [weak self] in
            do {
                let bridge = try launcher.createVM(options: options)
                let port = try bridge.start(port: 0, dataDir: dataDir, token: token.value)
                self?.queue.async { self?.connect(port: port, token: token, ioDir: dirs[3]) }
            } catch {
                self?.queue.async { self?.apply(.startFailed) }
            }
        }
        thread.stackSize = 16 * 1024 * 1024
        thread.name = "jvm"
        thread.start()
    }

    private func connect(port: Int, token: LaunchToken, ioDir: URL) {
        guard let url = URL(string: "ws://127.0.0.1:\(port)\(LoopbackUpgradeValidator.path)") else { return apply(.startFailed) }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token.value)", forHTTPHeaderField: "Authorization")
        let session = URLSession(configuration: .ephemeral)
        let socket = session.webSocketTask(with: request)
        self.session = session
        self.socket = socket
        let handler = HostFrameHandler(
            send: { [weak self] data in self?.socket?.send(.string(String(decoding: data, as: UTF8.self))) { _ in } },
            close: { [weak self] _ in self?.queue.async { self?.apply(.connectionLost) } },
            // Fail closed until the gateway policy lands (J6.1): the jar gets `blocked`, never a direct connection.
            net: { _, reply in reply(.failure(code: "blocked", message: "network gateway not wired")) },
            web: makeWebHooks())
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
                case .failure: self.apply(self.lifecycle.state == .stopping ? .shutdownComplete : .connectionLost)
                case .success(let message):
                    if case .string(let s) = message { handler.receive(Data(s.utf8)) }
                    else { self.apply(.connectionLost) }
                    if handler.isReady, self.lifecycle.state == .starting { self.apply(.ready); self.finishWaiters(nil) }
                    if handler.overloadedSeen { handler.clearOverloaded(); self.apply(.overloaded) }
                    self.receiveLoop(socket: socket, handler: handler)
                }
            }
        }
    }
}
