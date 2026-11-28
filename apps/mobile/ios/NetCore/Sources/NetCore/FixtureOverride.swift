#if DEBUG
import Foundation

/// DEBUG-only test hook (amendments F): for exactly this host name the client connects to `ip:port` over plain http
/// with `Host: hostname`, bypassing DNS and the address checks. Nothing else is affected. It arrives as the launch
/// argument `-ostrel-fixture <hostname>=<ip>:<port>`. This whole file is compiled out of Release builds and
/// `scripts/check-release-no-test-hook.sh` fails if a trace of it is found in one.
struct FixtureOverride: Equatable {
    let hostname: String
    let ip: String
    let port: Int

    static let argument = "-ostrel-fixture"

    static func parse(arguments: [String]) -> FixtureOverride? {
        guard let i = arguments.firstIndex(of: argument), i + 1 < arguments.count else { return nil }
        return parse(value: arguments[i + 1])
    }

    static func parse(value: String) -> FixtureOverride? {
        guard let eq = value.firstIndex(of: "="), let colon = value.lastIndex(of: ":"), eq < colon else { return nil }
        let host = String(value[..<eq]).lowercased()
        let ip = String(value[value.index(after: eq)..<colon])
        guard RequestPolicy.isValidHost(host), !ip.isEmpty, ip.allSatisfy({ $0.isNumber || $0 == "." }),
              let port = Int(value[value.index(after: colon)...]), (1...65535).contains(port) else { return nil }
        return FixtureOverride(hostname: host, ip: ip, port: port)
    }

    /// True only for the exact host name; the port in the request must still be 443 (what core always sends).
    func matches(host: String) -> Bool { host.lowercased() == hostname }
}
#endif
