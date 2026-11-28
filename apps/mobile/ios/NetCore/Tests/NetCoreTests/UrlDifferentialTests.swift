import XCTest
@testable import NetCore

final class UrlDifferentialTests: XCTestCase {
    private func rows() throws -> [[String: Any]] {
        try XCTUnwrap(Fixtures.json("url-differential.json") as? [[String: Any]])
    }

    private func components(_ any: Any) -> RequestComponents? {
        guard let d = any as? [String: Any], let s = d["scheme"] as? String, let h = d["host"] as? String, let p = d["port"] as? Int, let q = d["pathAndQuery"] as? String else { return nil }
        return RequestComponents(scheme: s, host: h, port: p, pathAndQuery: q)
    }

    /// The Swift reference parser rejects or normalizes every input exactly as the TypeScript parser does.
    func testReferenceParserAgreesWithTheSharedTable() throws {
        let table = try rows()
        XCTAssertGreaterThan(table.count, 25)
        for row in table {
            let input = try XCTUnwrap(row["input"] as? String)
            let parsed = StrictUrlReference.parse(input)
            if (row["expected"] as? String) == "reject" {
                XCTAssertNil(parsed, "should reject \(input.debugDescription)")
            } else {
                XCTAssertEqual(parsed, components(try XCTUnwrap(row["expected"])), "normalizing \(input.debugDescription)")
            }
        }
    }

    /// Whatever core would hand the plugin for a row, the plugin rebuilds the same host, port and path.
    func testPluginRebuildsEveryAcceptedRowUnchanged() throws {
        for row in try rows() {
            guard let expected = components(row["expected"] as Any) else { continue }
            let url = try RequestPolicy.url(for: expected)
            XCTAssertEqual(url.scheme, "https")
            XCTAssertEqual(url.host, expected.host)
            XCTAssertNil(url.port)
            let rebuilt = (url.path.isEmpty ? "/" : url.path) + (url.query.map { "?\($0)" } ?? "")
            XCTAssertEqual(rebuilt, expected.pathAndQuery, "\(row["input"] ?? "")")
        }
    }

    /// Hostile component values (what a compromised web layer could send) are refused by the plugin itself.
    func testPluginRefusesHostileComponents() {
        let ok = RequestComponents(scheme: "https", host: "repo.example.invalid", port: 443, pathAndQuery: "/x")
        var cases: [(String, RequestComponents)] = []
        for host in ["a.invalid@b.invalid", "a.invalid\\@b.invalid", "user:pw@repo.example.invalid", "repo.example.invalid:8443", "[::1]", "127.0.0.1", "10.0.0.1", "localhost", "*.example.invalid", "Repo.Example.Invalid", "repo.example.invalid.", "repo..example.invalid", "-a.example.invalid", "re po.example.invalid", "repo.example.invalid\n", "b\u{fc}cher.example.invalid", ""] {
            var c = ok; c.host = host
            cases.append(("host \(host.debugDescription)", c))
        }
        for path in ["x", "", "/a b", "/a\tb", "/a\nb", "/a\\b", "/a#frag", "/a%zz", "/a%2", "/a\u{7f}"] {
            var c = ok; c.pathAndQuery = path
            cases.append(("path \(path.debugDescription)", c))
        }
        var http = ok; http.scheme = "http"
        var ftp = ok; ftp.scheme = "ftp"
        var p8443 = ok; p8443.port = 8443
        var p80 = ok; p80.port = 80
        cases += [("http", http), ("ftp", ftp), ("port 8443", p8443), ("port 80", p80)]
        for (label, c) in cases {
            XCTAssertThrowsError(try RequestPolicy.url(for: c), label) { e in XCTAssertEqual((e as? NetError)?.code, .badUrl, label) }
        }
    }

    func testPercentEscapesAreKeptAndRawNonAsciiIsEncoded() throws {
        let url = try RequestPolicy.url(for: RequestComponents(scheme: "https", host: "repo.example.invalid", port: 443, pathAndQuery: "/a%20b/\u{e9}?q=%41&r=\u{e9}"))
        XCTAssertEqual(url.absoluteString, "https://repo.example.invalid/a%20b/%C3%A9?q=%41&r=%C3%A9")
    }
}
