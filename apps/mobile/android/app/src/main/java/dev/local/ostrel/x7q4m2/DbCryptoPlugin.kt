package dev.local.ostrel.x7q4m2

import android.util.Log
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import net.zetetic.database.sqlcipher.SQLiteDatabase
import java.io.File
import java.util.concurrent.Executors

/**
 * What core needs from native code to move the database to an encrypted file (`DbCryptoPort`): whether a key exists, make one,
 * forget it, look at a database file, and write an encrypted copy of a plain one. Mirrors the DbCrypto plugin in SecretsPlugin.swift.
 * **No method takes or returns the key.** The key is kept where the SQLite plugin itself reads it (its encrypted preferences, sealed by
 * a Keystore key), so the plugin opens the file by itself. Paths are relative to the storage root.
 */
@CapacitorPlugin(name = "DbCrypto")
class DbCryptoPlugin : Plugin() {
    private val worker = Executors.newSingleThreadExecutor()
    private val prefs by lazy { KeystorePrefs.open(context, DbKey.PREFS_FILE) }

    override fun load() {
        System.loadLibrary("sqlcipher")
    }

    private fun readKey(): String? = prefs.getString(DbKey.ENTRY, null)?.takeIf { it.isNotEmpty() }

    private fun fail(call: PluginCall, what: String, code: String = "db_crypto") = call.reject(what, code)

    @PluginMethod
    fun keyState(call: PluginCall) {
        worker.execute {
            try {
                call.resolve(JSObject().put("state", if (readKey() == null) "absent" else "present"))
            } catch (e: Exception) {
                fail(call, "could not read the key state")
            }
        }
    }

    @PluginMethod
    fun createKey(call: PluginCall) {
        worker.execute {
            try {
                if (prefs.edit().putString(DbKey.ENTRY, DbKey.generate()).commit()) call.resolve() else fail(call, "could not create the database key")
            } catch (e: Exception) {
                fail(call, "could not create the database key")
            }
        }
    }

    @PluginMethod
    fun deleteKey(call: PluginCall) {
        worker.execute {
            try {
                if (prefs.edit().remove(DbKey.ENTRY).commit()) call.resolve() else fail(call, "could not forget the database key")
            } catch (e: Exception) {
                fail(call, "could not forget the database key")
            }
        }
    }

    // inspect

    @PluginMethod
    fun inspect(call: PluginCall) {
        val file = call.getString("path")?.let { StorageRoot.resolve(context, it) } ?: return fail(call, "the path is not inside the storage root", "bad_request")
        worker.execute {
            try {
                if (!file.exists()) return@execute call.resolve(JSObject().put("kind", "missing"))
                // A plain file opens without a key; an encrypted one only with the stored key; anything else is unreadable.
                open(file, null)?.let { return@execute call.resolve(facts(it, "plain")) }
                val key = readKey()
                if (key != null) open(file, key)?.let { return@execute call.resolve(facts(it, "encrypted")) }
                call.resolve(JSObject().put("kind", "unreadable"))
            } catch (e: Exception) {
                fail(call, "could not inspect the database")
            }
        }
    }

    private fun open(file: File, key: String?): SQLiteDatabase? {
        var db: SQLiteDatabase? = null
        return try {
            db = SQLiteDatabase.openDatabase(file.path, key ?: "", null, SQLiteDatabase.OPEN_READWRITE, null, null)
            // Reading the schema is what fails on a file that is encrypted (or damaged) when the key is missing or wrong.
            db.rawQuery("SELECT count(*) FROM sqlite_master", arrayOf<String>()).use { it.moveToFirst() }
            db
        } catch (e: Exception) {
            Log.w(TAG, "open keyed=${key != null} failed: ${e.javaClass.simpleName}")
            try { db?.close() } catch (_: Exception) {}
            null
        }
    }

    private fun text(db: SQLiteDatabase, sql: String): String? =
        db.rawQuery(sql, arrayOf<String>()).use { if (it.moveToFirst() && !it.isNull(0)) it.getString(0) else null }

    private fun texts(db: SQLiteDatabase, sql: String): List<String> =
        db.rawQuery(sql, arrayOf<String>()).use { c ->
            val out = ArrayList<String>()
            while (c.moveToNext()) if (!c.isNull(0)) out.add(c.getString(0))
            out
        }

    /** The facts the conversion compares: integrity, the row count of every table, `user_version`. Closes the connection. */
    private fun facts(db: SQLiteDatabase, kind: String): JSObject {
        db.use {
            val tables = JSObject()
            for (name in texts(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")) {
                val quoted = "\"" + name.replace("\"", "\"\"") + "\""
                tables.put(name, text(db, "SELECT count(*) FROM $quoted")?.toIntOrNull() ?: -1)
            }
            return JSObject()
                .put("kind", kind)
                .put("integrity", text(db, "PRAGMA integrity_check") ?: "unknown")
                .put("tables", tables)
                .put("userVersion", text(db, "PRAGMA user_version")?.toIntOrNull() ?: -1)
        }
    }

    // exportEncrypted

    @PluginMethod
    fun exportEncrypted(call: PluginCall) {
        val source = call.getString("from")?.let { StorageRoot.resolve(context, it) }
        val target = call.getString("to")?.let { StorageRoot.resolve(context, it) }
        if (source == null || target == null) return fail(call, "a path is not inside the storage root", "bad_request")
        worker.execute {
            val key = readKey() ?: return@execute fail(call, "there is no database key", "export_failed")
            // The source must exist: the open below would otherwise make an empty database.
            if (!source.exists()) return@execute fail(call, "the plain database is missing", "export_failed")
            // What an earlier attempt that was killed left behind goes first: a copy is never resumed.
            cleanup(target)
            target.parentFile?.mkdirs()
            var db: SQLiteDatabase? = null
            try {
                val cipher = text(openMemory(), "PRAGMA cipher_version")
                if (cipher.isNullOrEmpty()) throw IllegalStateException("this is not SQLCipher")
                db = SQLiteDatabase.openDatabase(source.path, "", null, SQLiteDatabase.OPEN_READWRITE or SQLiteDatabase.CREATE_IF_NECESSARY, null, null)
                db.rawQuery("SELECT count(*) FROM sqlite_master", arrayOf<String>()).use { it.moveToFirst() }
                val version = text(db, "PRAGMA user_version")?.toIntOrNull() ?: 0
                try { text(db, "PRAGMA wal_checkpoint(TRUNCATE)") } catch (_: Exception) {} // fold the log into the file; failing to is harmless
                val quotedPath = target.path.replace("'", "''")
                db.execSQL("ATTACH DATABASE '$quotedPath' AS encrypted KEY '$key'")
                text(db, "SELECT sqlcipher_export('encrypted')")
                db.execSQL("PRAGMA encrypted.user_version = $version")
                db.execSQL("DETACH DATABASE encrypted")
                call.resolve()
            } catch (e: Exception) {
                Log.w(TAG, "export failed: ${e.javaClass.simpleName}: ${e.message?.replace(key, "[key]")}")
                try { db?.close() } catch (_: Exception) {}
                db = null
                cleanup(target) // a half-written copy is never left behind
                fail(call, "the encrypted copy could not be written", "export_failed")
            } finally {
                try { db?.close() } catch (_: Exception) {}
            }
        }
    }

    private fun openMemory(): SQLiteDatabase =
        SQLiteDatabase.create(null)

    private fun cleanup(target: File) {
        for (suffix in listOf("", "-journal", "-wal", "-shm")) File(target.path + suffix).delete()
    }

    private companion object {
        const val TAG = "DbCrypto"
    }
}
