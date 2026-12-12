package dev.local.ostrel.x7q4m2.ext

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Extensions keep a small bag of their own data on each series and chapter (`memo`) and expect it back on the next call. The app's
 * core does not keep it, so this does: what an extension returns is remembered here, and put back on a call that comes in without it.
 * It lives in the app's private storage next to the extensions and is removed with them.
 */
class MemoStore(context: Context) {
    private val db: SQLiteDatabase = run {
        val file = File(context.filesDir, "extensions/memo.db")
        file.parentFile?.mkdirs()
        SQLiteDatabase.openOrCreateDatabase(file, null).also {
            it.execSQL("CREATE TABLE IF NOT EXISTS memo (pkg TEXT NOT NULL, src TEXT NOT NULL, kind TEXT NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL, PRIMARY KEY (pkg, src, kind, k)) WITHOUT ROWID")
        }
    }

    @Synchronized
    fun putAll(pkg: String, src: String, kind: String, items: JSONArray) {
        db.beginTransaction()
        try {
            for (i in 0 until items.length()) put(pkg, src, kind, items.optJSONObject(i) ?: continue)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    @Synchronized
    fun put(pkg: String, src: String, kind: String, item: JSONObject) {
        val key = item.optString("key", "")
        val memo = item.optJSONObject("memo")
        if (key.isEmpty()) return
        if (memo == null) {
            db.execSQL("DELETE FROM memo WHERE pkg=? AND src=? AND kind=? AND k=?", arrayOf(pkg, src, kind, key))
        } else {
            db.execSQL("INSERT OR REPLACE INTO memo (pkg, src, kind, k, v) VALUES (?,?,?,?,?)", arrayOf(pkg, src, kind, key, memo.toString()))
        }
    }

    /** Puts the remembered memo into `item` when it came without one. */
    @Synchronized
    fun restore(pkg: String, src: String, kind: String, item: JSONObject) {
        if (item.has("memo")) return
        val key = item.optString("key", "")
        if (key.isEmpty()) return
        db.rawQuery("SELECT v FROM memo WHERE pkg=? AND src=? AND kind=? AND k=?", arrayOf(pkg, src, kind, key)).use { c ->
            if (c.moveToFirst()) item.put("memo", JSONObject(c.getString(0)))
        }
    }

    @Synchronized
    fun forget(pkg: String) {
        db.execSQL("DELETE FROM memo WHERE pkg=?", arrayOf(pkg))
    }
}
