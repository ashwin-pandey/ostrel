import Foundation
import Capacitor

/// The only way source requests leave the device. The address policy, request policy and transport live in
/// ios/NetCore (compiled into this target and unit-tested with `swift test`); this class is the thin bridge.
/// Errors reject with one of: BLOCKED_ADDRESS, TIMEOUT, BODY_TOO_LARGE, BAD_URL, NETWORK, ABORTED, PATH_ESCAPE.
@objc(NetPlugin)
public class NetPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NetPlugin"
    public let jsName = "Net"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
    ]

    private lazy var client: NetClient = {
        #if DEBUG
        return NetClient(resolver: SystemResolver(), transport: URLSessionTransport(), root: DevicePlugin.root, fixture: FixtureOverride.parse(arguments: ProcessInfo.processInfo.arguments))
        #else
        return NetClient(resolver: SystemResolver(), transport: URLSessionTransport(), root: DevicePlugin.root)
        #endif
    }()

    @objc func request(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), !id.isEmpty,
              let scheme = call.getString("scheme"), let host = call.getString("host"), let port = call.getInt("port"),
              let path = call.getString("pathAndQuery"), let method = call.getString("method") else {
            return call.reject("id, scheme, host, port, pathAndQuery and method are required", NetErrorCode.badUrl.rawValue)
        }
        var headers: [String: String] = [:]
        for (name, value) in call.getObject("headers") ?? [:] {
            guard let text = value as? String else { return call.reject("header values must be strings", NetErrorCode.badUrl.rawValue) }
            headers[name] = text
        }
        var body: Data?
        if let encoded = call.getString("bodyBase64"), !encoded.isEmpty {
            guard let data = Data(base64Encoded: encoded) else { return call.reject("bodyBase64 is not base64", NetErrorCode.badUrl.rawValue) }
            body = data
        }
        let request = NetRequest(
            id: id,
            components: RequestComponents(scheme: scheme, host: host, port: port, pathAndQuery: path),
            method: method,
            headers: headers,
            body: body,
            timeoutMs: call.getInt("timeoutMs") ?? 30_000,
            saveTo: call.getString("saveTo")
        )
        Task {
            do {
                let res = try await client.request(request)
                var out: [String: Any] = ["status": res.status, "headers": res.headers, "bodyBase64": res.body.base64EncodedString()]
                if let remote = res.remoteAddress { out["remoteAddress"] = remote }
                call.resolve(out)
            } catch let e as NetError {
                call.reject(e.message, e.code.rawValue)
            } catch {
                call.reject(error.localizedDescription, NetErrorCode.network.rawValue)
            }
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        if let id = call.getString("id") { client.cancel(id: id) }
        call.resolve()
    }
}
