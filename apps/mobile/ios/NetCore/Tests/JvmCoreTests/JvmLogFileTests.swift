import XCTest
@testable import JvmCore

final class LogScrubTests: XCTestCase {
    func testAddressesPathsTokensAndControlCharactersAreRemoved() {
        let s = LogScrub.scrub("fetch https://host.example.invalid/a?b=1 at /private/var/mobile/x/y token \(String(repeating: "ab", count: 20)) end\n\u{7}!")
        XCTAssertFalse(s.contains("example.invalid"))
        XCTAssertFalse(s.contains("/private"))
        XCTAssertFalse(s.contains(String(repeating: "ab", count: 20)))
        XCTAssertFalse(s.unicodeScalars.contains { $0.value < 0x20 })
        XCTAssertTrue(s.hasPrefix("fetch"))
    }

    func testLongLinesAreCut() {
        XCTAssertLessThanOrEqual(LogScrub.scrub(String(repeating: "word ", count: 200)).count, LogScrub.maxLineLength)
    }

    func testPlainTextIsKept() {
        XCTAssertEqual(LogScrub.scrub("[JvmServer] <- rpc.result id=c1 ok=true code=- ms=7500"), "[JvmServer] <- rpc.result id=c1 ok=true code=- ms=7500")
    }

    func testDomainIsTheRegistrableDomainOnly() {
        XCTAssertEqual(LogScrub.domain(of: "www.example.invalid"), "example.invalid")
        XCTAssertEqual(LogScrub.domain(of: "a.b.c.example.invalid"), "example.invalid")
        XCTAssertEqual(LogScrub.domain(of: "example.invalid"), "example.invalid")
        XCTAssertEqual(LogScrub.domain(of: "sub.example.co.uk"), "example.co.uk")
        XCTAssertEqual(LogScrub.domain(of: "WWW.Example.Invalid"), "example.invalid")
    }

    func testDomainRefusesWhatIsNotAHostName() {
        for bad in ["127.0.0.1", "localhost", "", "a b.example.invalid", "x.example.invalid/path", "[::1]"] { XCTAssertEqual(LogScrub.domain(of: bad), "-", bad) }
        XCTAssertEqual(LogScrub.domain(of: nil), "-")
    }

    func testDomainIsCutAtFortyCharacters() {
        let long = "www." + String(repeating: "a", count: 60) + ".invalid"
        XCTAssertLessThanOrEqual(LogScrub.domain(of: long).count, 40)
    }
}

final class JvmLogFileTests: XCTestCase {
    var dir: URL!
    var clock = Date(timeIntervalSince1970: 1_764_451_200) // 2025-11-29T21:20:00Z
    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("jvmlog-\(UUID().uuidString)/diagnostics")
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir.deletingLastPathComponent()) }

    private func make(maxBytes: Int = 4096) -> JvmLogFile { JvmLogFile(directory: dir, maxBytes: maxBytes, now: { self.clock }) }

    func testTheFolderAndFileAreCreatedAtOnceAndExcludedFromBackup() throws {
        _ = make()
        XCTAssertTrue(FileManager.default.fileExists(atPath: dir.appendingPathComponent("jvm.log").path))
        let values = try dir.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(values.isExcludedFromBackup, true)
    }

    func testOneLinePerEventWithTimeLevelAndText() throws {
        let log = make()
        log.append(level: "I", "[JvmServer] ready after 840 ms")
        log.append(level: "W", "[JvmServer] waiter timed out id=c3 type=apk.load")
        let lines = log.lines(last: 10)
        XCTAssertEqual(lines, ["2025-11-29T21:20:00.000Z I [JvmServer] ready after 840 ms", "2025-11-29T21:20:00.000Z W [JvmServer] waiter timed out id=c3 type=apk.load"])
    }

    func testEveryLineIsScrubbedBeforeItIsWritten() throws {
        let log = make()
        log.append(level: "I", "open https://secret.example.invalid/a/b from /private/var/mobile/x/y")
        let text = try String(contentsOf: dir.appendingPathComponent("jvm.log"))
        XCTAssertFalse(text.contains("secret.example.invalid"))
        XCTAssertFalse(text.contains("/private"))
    }

    func testTheFileIsCappedByRotatingToTheOldFile() throws {
        let log = make(maxBytes: 2000)
        for i in 0..<200 { log.append(level: "I", "[JvmServer] line number \(i) with some padding text") }
        let current = try Data(contentsOf: dir.appendingPathComponent("jvm.log")).count
        let old = try Data(contentsOf: dir.appendingPathComponent("jvm.log.1")).count
        XCTAssertLessThanOrEqual(current, 2000 + 200)
        XCTAssertGreaterThan(old, 0)
        XCTAssertLessThanOrEqual(old, 2000 + 200)
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.appendingPathComponent("jvm.log.2").path))
    }

    func testTheNewestLinesSurviveRotationInOrder() {
        let log = make(maxBytes: 2000)
        for i in 0..<200 { log.append(level: "I", "[JvmServer] line number \(i) with some padding text") }
        let last = log.lines(last: 5)
        XCTAssertEqual(last.count, 5)
        XCTAssertTrue(last.last!.hasSuffix("line number 199 with some padding text"))
        XCTAssertTrue(last.first!.hasSuffix("line number 195 with some padding text"))
        let more = log.lines(last: 30) // reaches back across the rotation
        XCTAssertEqual(more.count, 30)
        XCTAssertTrue(more.first!.hasSuffix("line number 170 with some padding text"))
    }

    func testDefaultCapIsAboutTwoHundredFiftySixKilobytes() {
        XCTAssertEqual(JvmLogFile.defaultMaxBytes, 256 * 1024)
    }

    func testAnExistingFileIsKeptAcrossLaunches() {
        let first = make()
        first.append(level: "I", "[JvmServer] first launch")
        let second = make()
        second.append(level: "I", "[JvmServer] second launch")
        XCTAssertEqual(second.lines(last: 10).count, 2)
    }

    func testManyThreadsNeverTearALine() {
        let log = make(maxBytes: 1_000_000)
        DispatchQueue.concurrentPerform(iterations: 8) { t in
            for i in 0..<100 { log.append(level: "I", "[JvmServer] thread \(t) item \(i)") }
        }
        let lines = log.lines(last: 2000)
        XCTAssertEqual(lines.count, 800)
        XCTAssertTrue(lines.allSatisfy { $0.range(of: #"^\d{4}-\d\d-\d\dT[\d:.]+Z I \[JvmServer\] thread \d item \d+$"#, options: .regularExpression) != nil })
    }

    func testAnUnwritableFolderNeverCrashes() throws {
        try FileManager.default.createDirectory(at: dir.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("file".utf8).write(to: dir) // a file where the folder must go
        let log = JvmLogFile(directory: dir, maxBytes: 1000, now: { self.clock })
        log.append(level: "I", "[JvmServer] still fine")
        XCTAssertEqual(log.lines(last: 5), [])
    }
}
