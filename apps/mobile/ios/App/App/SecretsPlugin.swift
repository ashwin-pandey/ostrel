import Foundation
import Capacitor
import Security
import SQLCipher

/// Secrets live only in the Keychain: generic passwords under one service, readable after the first unlock,
/// never synced or backed up off this device. A missing key is not an error; every other Keychain failure rejects.
@objc(SecretsPlugin)
public class SecretsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SecretsPlugin"
    public let jsName = "Secrets"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "delete", returnType: CAPPluginReturnPromise),
    ]

    static let service = "ostrel.secrets"

    private static func query(_ key: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
        ]
    }

    private func fail(_ call: CAPPluginCall, _ what: String, _ status: OSStatus) {
        call.reject("keychain \(what) failed (status \(status))")
    }

    @objc func get(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else { return call.reject("key is required") }
        var q = Self.query(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &item)
        if status == errSecItemNotFound { return call.resolve(["value": NSNull()]) }
        guard status == errSecSuccess, let data = item as? Data, let value = String(data: data, encoding: .utf8) else {
            return fail(call, "read", status)
        }
        call.resolve(["value": value])
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else { return call.reject("key is required") }
        guard let value = call.getString("value") else { return call.reject("value is required") }
        let data = Data(value.utf8)
        let update = SecItemUpdate(Self.query(key) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if update == errSecSuccess { return call.resolve() }
        guard update == errSecItemNotFound else { return fail(call, "update", update) }
        var add = Self.query(key)
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(add as CFDictionary, nil)
        status == errSecSuccess ? call.resolve() : fail(call, "write", status)
    }

    @objc func delete(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else { return call.reject("key is required") }
        let status = SecItemDelete(Self.query(key) as CFDictionary)
        status == errSecSuccess || status == errSecItemNotFound ? call.resolve() : fail(call, "delete", status)
    }
}

// MARK: Database encryption (decision D9)

/// The database key in the Keychain, under the **SQLite plugin's own item** (account `<iosKeychainPrefix>_CapacitorSQLitePlugin`,
/// service `unlockSecret`, see capacitor.config.ts), so the plugin reads it by itself when it opens the file in `secret` mode. The
/// plugin writes no accessibility class (so a key it wrote would only be readable while the phone is unlocked); this one is written
/// `AfterFirstUnlockThisDeviceOnly`, never synced, so background work still runs after the first unlock and a backup restored on
/// another phone cannot open the file. The passphrase is the key as 64 lower-case hex characters: the plugin builds
/// `PRAGMA key = '<passphrase>'` by string concatenation, which rules out the raw `x'..'` form.
enum DbKeychain {
    static let account = "ostrel_CapacitorSQLitePlugin"
    static let service = "unlockSecret"

    private static var match: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account,
         kSecAttrSynchronizable as String: kSecAttrSynchronizableAny]
    }

    enum Failure: Error { case keychain(OSStatus), random(OSStatus) }

    /// The stored passphrase, or nil when there is none.
    static func read() throws -> String? {
        var q = match
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data, let text = String(data: data, encoding: .utf8) else { throw Failure.keychain(status) }
        return text
    }

    /// Makes 32 random bytes and stores them, replacing any key that was there (a reinstalled app finds the old key and no file).
    static func createKey() throws {
        var bytes = [UInt8](repeating: 0, count: 32)
        let r = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        guard r == errSecSuccess else { throw Failure.random(r) }
        try remove()
        var add: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
        add[kSecValueData as String] = Data(bytes.map { String(format: "%02x", $0) }.joined().utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        add[kSecAttrSynchronizable as String] = false
        let status = SecItemAdd(add as CFDictionary, nil)
        guard status == errSecSuccess else { throw Failure.keychain(status) }
    }

    static func remove() throws {
        let status = SecItemDelete(match as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure.keychain(status) }
    }
}

/// What core needs from native code to move the database to an encrypted file (`DbCryptoPort`): whether a key exists, make one,
/// forget it, look at a database file, and write an encrypted copy of a plain one. **No method takes or returns the key.** Paths are
/// relative to the storage root and resolved like `DevicePlugin.resolve`.
@objc(DbCryptoPlugin)
public class DbCryptoPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "DbCryptoPlugin"
    public let jsName = "DbCrypto"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "keyState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "createKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "inspect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "exportEncrypted", returnType: CAPPluginReturnPromise),
    ]

    private let queue = DispatchQueue(label: "ostrel.dbcrypto")

    private func fail(_ call: CAPPluginCall, _ what: String, _ code: String = "db_crypto") {
        call.reject(what, code)
    }

    @objc func keyState(_ call: CAPPluginCall) {
        queue.async {
            do { call.resolve(["state": try DbKeychain.read() == nil ? "absent" : "present"]) } catch { self.fail(call, "could not read the key state") }
        }
    }

    @objc func createKey(_ call: CAPPluginCall) {
        queue.async {
            do { try DbKeychain.createKey(); call.resolve() } catch { self.fail(call, "could not create the database key") }
        }
    }

    @objc func deleteKey(_ call: CAPPluginCall) {
        queue.async {
            do { try DbKeychain.remove(); call.resolve() } catch { self.fail(call, "could not forget the database key") }
        }
    }

    // MARK: inspect

    @objc func inspect(_ call: CAPPluginCall) {
        guard let path = call.getString("path"), let url = DevicePlugin.resolve(path) else { return fail(call, "the path is not inside the storage root", "bad_request") }
        queue.async {
            Self.adoptLegacyLocation(into: url)
            guard FileManager.default.fileExists(atPath: url.path) else { jvmLog("[DbCrypto] inspect kind=missing"); return call.resolve(["kind": "missing"]) }
            // A plain file opens without a key; an encrypted one only with the stored key; anything else is unreadable.
            if let db = Self.open(url, key: nil) { jvmLog("[DbCrypto] inspect kind=plain"); return call.resolve(Self.facts(db, kind: "plain")) }
            if let key = try? DbKeychain.read(), let db = Self.open(url, key: key) { jvmLog("[DbCrypto] inspect kind=encrypted"); return call.resolve(Self.facts(db, kind: "encrypted")) }
            jvmLog("[DbCrypto] inspect kind=unreadable")
            call.resolve(["kind": "unreadable"])
        }
    }

    /// Before this build the SQLite plugin kept the database in the app's Documents folder; the plugin is now told to use the storage
    /// root. An existing database is moved there (with its write-ahead log files) before anything opens it: a rename on one volume,
    /// so there is never a moment without the file. Nothing is moved when the new place already has a database.
    private static func adoptLegacyLocation(into target: URL) {
        let fm = FileManager.default
        guard target.lastPathComponent == "ostrelSQLite.db", !fm.fileExists(atPath: target.path),
              let documents = fm.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
        let legacy = documents.appendingPathComponent("ostrelSQLite.db")
        guard fm.fileExists(atPath: legacy.path) else { return }
        try? fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
        do {
            // The log files first: a main file without its log would lose the last writes; a log without its main file is harmless.
            for suffix in ["-wal", "-shm", "-journal"] {
                let from = URL(fileURLWithPath: legacy.path + suffix), to = URL(fileURLWithPath: target.path + suffix)
                if fm.fileExists(atPath: from.path) { try fm.moveItem(at: from, to: to) }
            }
            try fm.moveItem(at: legacy, to: target)
        } catch {
            jvmLog("[DbCrypto] could not move the database to the storage root")
        }
    }

    private static func open(_ url: URL, key: String?) -> OpaquePointer? {
        var db: OpaquePointer?
        func fail(_ what: String) -> OpaquePointer? {
            // SQLite's own message carries no data; the code and text tell why a file did not open.
            jvmLog("[DbCrypto] open \(what) keyed=\(key == nil ? "no" : "yes") code=\(sqlite3_extended_errcode(db)) message=\(String(cString: sqlite3_errmsg(db)))")
            sqlite3_close(db)
            return nil
        }
        guard sqlite3_open_v2(url.path, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX, nil) == SQLITE_OK else { return fail("failed") }
        // The same statement the SQLite plugin uses to key a connection (the passphrase is hex, so it has no quote in it).
        if let key, sqlite3_exec(db, "PRAGMA key = '\(key)'", nil, nil, nil) != SQLITE_OK { return fail("key") }
        // Reading the schema is what fails on a file that is encrypted (or damaged) when the key is missing or wrong.
        guard sqlite3_exec(db, "SELECT count(*) FROM sqlite_master", nil, nil, nil) == SQLITE_OK else { return fail("read") }
        return db
    }

    private static func text(_ db: OpaquePointer?, _ sql: String) -> String? {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return nil }
        defer { sqlite3_finalize(stmt) }
        guard sqlite3_step(stmt) == SQLITE_ROW, let c = sqlite3_column_text(stmt, 0) else { return nil }
        return String(cString: c)
    }

    private static func texts(_ db: OpaquePointer?, _ sql: String) -> [String] {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return [] }
        defer { sqlite3_finalize(stmt) }
        var out: [String] = []
        while sqlite3_step(stmt) == SQLITE_ROW { if let c = sqlite3_column_text(stmt, 0) { out.append(String(cString: c)) } }
        return out
    }

    /// The facts the conversion compares: integrity, the row count of every table, `user_version`. Closes the connection.
    private static func facts(_ db: OpaquePointer?, kind: String) -> [String: Any] {
        defer { sqlite3_close(db) }
        let integrity = text(db, "PRAGMA integrity_check") ?? "unknown"
        var tables: [String: Int] = [:]
        for name in texts(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name") {
            let quoted = "\"" + name.replacingOccurrences(of: "\"", with: "\"\"") + "\""
            tables[name] = Int(text(db, "SELECT count(*) FROM \(quoted)") ?? "") ?? -1
        }
        let version = Int(text(db, "PRAGMA user_version") ?? "") ?? -1
        return ["kind": kind, "integrity": integrity, "tables": tables, "userVersion": version]
    }

    // MARK: exportEncrypted

    @objc func exportEncrypted(_ call: CAPPluginCall) {
        guard let from = call.getString("from"), let source = DevicePlugin.resolve(from),
              let to = call.getString("to"), let target = DevicePlugin.resolve(to) else { return fail(call, "a path is not inside the storage root", "bad_request") }
        queue.async {
            let fm = FileManager.default
            guard let key = try? DbKeychain.read() else { return self.fail(call, "there is no database key", "export_failed") }
            // The source must exist: the open below carries CREATE, which would otherwise make an empty database.
            guard fm.fileExists(atPath: source.path) else { return self.fail(call, "the plain database is missing", "export_failed") }
            // What an earlier attempt that was killed left behind (the copy and its journal files) goes first: a copy is never resumed.
            for suffix in ["", "-journal", "-wal", "-shm"] { try? fm.removeItem(atPath: target.path + suffix) }
            try? fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)

            var db: OpaquePointer?
            defer { sqlite3_close(db) }
            var version = 0
            func outcome(_ rc: Int32, done: Bool = false) -> SqlOutcome {
                rc == SQLITE_OK || (done && rc == SQLITE_DONE) ? SqlOutcome(code: 0, message: "") : SqlOutcome(code: sqlite3_extended_errcode(db), message: String(cString: sqlite3_errmsg(db)))
            }
            func exec(_ sql: String) -> SqlOutcome { outcome(sqlite3_exec(db, sql, nil, nil, nil)) }

            let steps = [
                // Does this code run on SQLCipher? On the system's SQLite there is neither `ATTACH ... KEY` nor `sqlcipher_export`.
                DbExportStep(name: "cipher_version") {
                    var probe: OpaquePointer?
                    defer { sqlite3_close(probe) }
                    guard sqlite3_open(":memory:", &probe) == SQLITE_OK else { return SqlOutcome(code: -1, message: "cannot open a memory database") }
                    let v = Self.text(probe, "PRAGMA cipher_version")
                    jvmLog(DbExportRunner.cipherVersionLine(v))
                    return v == nil || v!.isEmpty ? SqlOutcome(code: -1, message: "this is not SQLCipher") : SqlOutcome(code: 0, message: "")
                },
                DbExportStep(name: "open") {
                    // CREATE is needed even though the file exists: an attached database is opened with the flags of the connection it
                    // is attached to, and without CREATE `ATTACH` cannot make the new encrypted file ("unable to open database", code 14).
                    // This was the failure of the first real run. The file is checked to exist before, so nothing is created here.
                    let rc = sqlite3_open_v2(source.path, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX, nil)
                    if rc != SQLITE_OK { return outcome(rc) }
                    let read = exec("SELECT count(*) FROM sqlite_master")
                    if !read.ok { return read }
                    version = Int(Self.text(db, "PRAGMA user_version") ?? "") ?? 0
                    _ = exec("PRAGMA wal_checkpoint(TRUNCATE)") // fold the write-ahead log into the file; failing to is harmless
                    return read
                },
                DbExportStep(name: "attach") {
                    var stmt: OpaquePointer?
                    defer { sqlite3_finalize(stmt) }
                    let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
                    let rc = sqlite3_prepare_v2(db, "ATTACH DATABASE ?1 AS encrypted KEY ?2", -1, &stmt, nil)
                    if rc != SQLITE_OK { return outcome(rc) }
                    sqlite3_bind_text(stmt, 1, target.path, -1, transient)
                    sqlite3_bind_text(stmt, 2, key, -1, transient)
                    return outcome(sqlite3_step(stmt), done: true)
                },
                // `sqlcipher_export` copies the schema and every row, not the user_version: that is set on the copy by hand.
                DbExportStep(name: "export") { exec("SELECT sqlcipher_export('encrypted')") },
                DbExportStep(name: "user_version") { exec("PRAGMA encrypted.user_version = \(version)") },
                DbExportStep(name: "detach") { exec("DETACH DATABASE encrypted") },
            ]
            if let failure = DbExportRunner.run(steps, log: { jvmLog($0); NSLog("%@", $0) }) {
                for suffix in ["", "-journal", "-wal", "-shm"] { try? fm.removeItem(atPath: target.path + suffix) } // a half-written copy is never left behind
                return self.fail(call, failure.text, "export_failed")
            }
            call.resolve()
        }
    }
}
