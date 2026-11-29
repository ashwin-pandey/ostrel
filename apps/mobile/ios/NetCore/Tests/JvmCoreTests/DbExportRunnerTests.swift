import XCTest
@testable import JvmCore

/// The first real run of the database encryption ended in `export_failed` with no way to tell which step failed or why. The export is
/// now a list of named steps run in order, and the first failure is reported with its step, the SQLite code and the SQLite message.
final class DbExportRunnerTests: XCTestCase {
    private func steps(failing: String? = nil, code: Int32 = 1, message: String = "boom", ran: UnsafeMutablePointer<[String]>? = nil) -> [DbExportStep] {
        DbExportRunner.stepNames.map { name in
            DbExportStep(name: name) {
                ran?.pointee.append(name)
                return name == failing ? SqlOutcome(code: code, message: message) : SqlOutcome(code: 0, message: "")
            }
        }
    }

    func testTheStepsAreTheSixNamedOnesInOrder() {
        XCTAssertEqual(DbExportRunner.stepNames, ["cipher_version", "open", "attach", "export", "user_version", "detach"])
    }

    func testAllStepsRunInOrderAndSuccessIsNil() {
        var ran: [String] = []
        XCTAssertNil(DbExportRunner.run(steps(ran: &ran), log: { _ in }))
        XCTAssertEqual(ran, DbExportRunner.stepNames)
    }

    func testTheFirstFailureStopsTheRunAndNamesTheStepTheCodeAndTheMessage() {
        var ran: [String] = []
        let failure = DbExportRunner.run(steps(failing: "export", code: 21, message: "no such function: sqlcipher_export", ran: &ran), log: { _ in })
        XCTAssertEqual(failure?.step, "export")
        XCTAssertEqual(failure?.code, 21)
        XCTAssertEqual(failure?.message, "no such function: sqlcipher_export")
        XCTAssertEqual(ran, ["cipher_version", "open", "attach", "export"]) // nothing after the failed step ran
    }

    func testEveryStepLeavesALineAndAFailureLeavesItsCodeAndMessage() {
        var lines: [String] = []
        _ = DbExportRunner.run(steps(failing: "attach", code: 14, message: "unable to open database file"), log: { lines.append($0) })
        XCTAssertEqual(lines, [
            "[DbCrypto] export step=cipher_version ok",
            "[DbCrypto] export step=open ok",
            "[DbCrypto] export step=attach failed code=14 message=unable to open database file",
        ])
    }

    func testTheTextForTheCallerNamesTheStep() {
        let f = DbExportFailure(step: "attach", code: 14, message: "unable to open database file")
        XCTAssertEqual(f.text, "the export failed at attach (code 14): unable to open database file")
    }

    func testAMessageNeverCarriesTheKeyAPathOrALongRun() {
        let key = String(repeating: "ab", count: 32)
        let failure = DbExportRunner.run(steps(failing: "attach", message: "cannot attach /private/var/mobile/Containers/Data/x/y with key \(key)"), log: { _ in })
        XCTAssertFalse(failure!.message.contains(key))
        XCTAssertFalse(failure!.message.contains("/private"))
        XCTAssertFalse(failure!.text.contains(key))
        var lines: [String] = []
        _ = DbExportRunner.run(steps(failing: "attach", message: "bad key \(key)"), log: { lines.append($0) })
        XCTAssertFalse(lines.joined().contains(key))
    }

    func testALongMessageIsCut() {
        let failure = DbExportRunner.run(steps(failing: "open", message: String(repeating: "word ", count: 100)), log: { _ in })
        XCTAssertLessThanOrEqual(failure!.message.count, 160)
    }

    func testTheCipherVersionLineSaysWhetherThisIsSQLCipher() {
        XCTAssertEqual(DbExportRunner.cipherVersionLine(nil), "[DbCrypto] cipher_version=none (this is not SQLCipher)")
        XCTAssertEqual(DbExportRunner.cipherVersionLine("4.14.0 community"), "[DbCrypto] cipher_version=4.14.0 community")
        XCTAssertEqual(DbExportRunner.cipherVersionLine("bad /private/x"), "[DbCrypto] cipher_version=bad")
    }
}
