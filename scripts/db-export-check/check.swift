// Runs the plugin's encrypted export against the real SQLCipher on the Mac (see check.sh). The first real run of the database
// encryption failed at `ATTACH` ("unable to open database", code 14): the source had been opened without SQLITE_OPEN_CREATE, and an
// attached database inherits the flags of its connection. Case A shows that failure, case B is the fix and checks the copy.
import Foundation
import SQLCipher

func text(_ db: OpaquePointer?, _ sql: String) -> String? {
    var stmt: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return nil }
    defer { sqlite3_finalize(stmt) }
    guard sqlite3_step(stmt) == SQLITE_ROW, let c = sqlite3_column_text(stmt, 0) else { return nil }
    return String(cString: c)
}
func exec(_ db: OpaquePointer?, _ sql: String) -> String? {
    sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK ? nil : "code=\(sqlite3_extended_errcode(db)) \(String(cString: sqlite3_errmsg(db)))"
}

let dir = CommandLine.arguments[1]
let key = String(repeating: "ab", count: 32)
var failed = false
func check(_ ok: Bool, _ what: String) { print(ok ? "ok   " : "FAIL ", what); if !ok { failed = true } }

// A plain database with what the app's has: write-ahead log, foreign keys, an index, a version.
let plain = dir + "/plain.db"
var db: OpaquePointer?
sqlite3_open_v2(plain, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nil)
check((text(db, "PRAGMA cipher_version") ?? "").isEmpty == false, "this is SQLCipher (cipher_version \(text(db, "PRAGMA cipher_version") ?? "none"))")
_ = exec(db, "PRAGMA journal_mode=WAL")
check(exec(db, """
CREATE TABLE repo(id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE source(id INTEGER PRIMARY KEY, repo_id INTEGER NOT NULL REFERENCES repo(id) ON DELETE RESTRICT, name TEXT);
CREATE INDEX source_repo ON source(repo_id);
INSERT INTO repo VALUES (1, 'R'), (2, 'S');
INSERT INTO source VALUES (1, 1, 'a'), (2, 1, 'b'), (3, 2, 'c');
PRAGMA user_version = 31;
""") == nil, "plain database created (WAL, foreign keys, index)")
sqlite3_close(db)

func export(to enc: String, flags: Int32) -> String? {
    var db: OpaquePointer?
    defer { sqlite3_close(db) }
    guard sqlite3_open_v2(plain, &db, flags | SQLITE_OPEN_FULLMUTEX, nil) == SQLITE_OK else { return "open" }
    let version = Int(text(db, "PRAGMA user_version") ?? "") ?? 0
    var stmt: OpaquePointer?
    defer { sqlite3_finalize(stmt) }
    guard sqlite3_prepare_v2(db, "ATTACH DATABASE ?1 AS encrypted KEY ?2", -1, &stmt, nil) == SQLITE_OK else { return "attach prepare" }
    let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    sqlite3_bind_text(stmt, 1, enc, -1, transient)
    sqlite3_bind_text(stmt, 2, key, -1, transient)
    guard sqlite3_step(stmt) == SQLITE_DONE else { return "attach: \(String(cString: sqlite3_errmsg(db)))" }
    if let e = exec(db, "SELECT sqlcipher_export('encrypted')") { return "export: \(e)" }
    if let e = exec(db, "PRAGMA encrypted.user_version = \(version)") { return "user_version: \(e)" }
    if let e = exec(db, "DETACH DATABASE encrypted") { return "detach: \(e)" }
    return nil
}

// A: the failure of the first real run
let a = export(to: dir + "/a.db", flags: SQLITE_OPEN_READWRITE)
check(a?.hasPrefix("attach: unable to open database") == true, "without CREATE the attach fails as it did on the phone (\(a ?? "no error"))")

// B: the fix
let enc = dir + "/b.db"
check(export(to: enc, flags: SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE) == nil, "with CREATE the export succeeds")
db = nil
sqlite3_open_v2(enc, &db, SQLITE_OPEN_READWRITE, nil)
check(exec(db, "SELECT count(*) FROM sqlite_master") != nil, "the copy is not readable without the key")
sqlite3_close(db); db = nil
sqlite3_open_v2(enc, &db, SQLITE_OPEN_READWRITE, nil)
check(exec(db, "PRAGMA key = '\(key)'") == nil, "the key is accepted")
check(text(db, "SELECT count(*) FROM repo") == "2" && text(db, "SELECT count(*) FROM source") == "3", "every row is in the copy")
check(text(db, "PRAGMA user_version") == "31", "user_version is carried over")
check(text(db, "PRAGMA integrity_check") == "ok", "integrity_check is ok")
check(text(db, "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = 'source_repo'") == "1", "the index is in the copy")
sqlite3_close(db)
exit(failed ? 1 : 0)
