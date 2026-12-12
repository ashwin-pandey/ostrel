package dev.local.ostrel.x7q4m2

import android.content.Context
import java.io.File
import java.nio.file.Files

/**
 * The app's storage root: `<files>/Application Support/ostrel`. It is where @capacitor/filesystem puts
 * `Directory.Library` paths on Android, so the web layer and the native plugins agree on one folder.
 * Every path a plugin takes is relative to it and may not leave it.
 */
object StorageRoot {
    fun root(context: Context): File = File(File(context.filesDir, "Application Support"), "ostrel")

    /**
     * The SQLite plugin always keeps database files in the app's `databases` folder and cannot be pointed elsewhere, while core expects
     * the file at `db/ostrelSQLite.db` below the storage root, where the web layer's file calls can reach it (they refuse a link that
     * leads outside the app's files folder). So the `databases` folder is made a link to `<root>/db`: the plugin's file calls follow the
     * link and the real files live inside the root. Anything already in a real `databases` folder is moved across first.
     */
    fun databases(context: Context): File = context.getDatabasePath("ostrel").parentFile!!

    /** Makes the root, `<root>/db` and the `databases` link. Safe to call on every start. */
    fun ensureLayout(context: Context) {
        val root = root(context).apply { mkdirs() }
        val real = File(root, "db")
        // An earlier build made `<root>/db` a link the other way round: it goes, the folder it pointed at is what gets moved below.
        if (Files.isSymbolicLink(real.toPath())) Files.delete(real.toPath())
        real.mkdirs()
        val dbs = databases(context)
        val link = dbs.toPath()
        if (Files.isSymbolicLink(link)) return
        if (dbs.exists()) {
            dbs.listFiles()?.forEach { Files.move(it.toPath(), File(real, it.name).toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING) }
            dbs.delete()
        }
        Files.createSymbolicLink(link, real.toPath())
    }

    /**
     * The same rules as `normalizePath` in apps/mobile/src/adapters/files.ts. Returns null for a path that escapes the
     * root (absolute, backslash, NUL, climbing above it, or a link that points outside) and for the root itself.
     */
    fun resolve(context: Context, relative: String): File? {
        if (relative.startsWith("/") || relative.contains('\\') || relative.contains('\u0000')) return null
        val parts = ArrayList<String>()
        for (part in relative.split('/')) {
            if (part.isEmpty() || part == ".") continue
            if (part == "..") {
                if (parts.isEmpty()) return null
                parts.removeAt(parts.size - 1)
            } else {
                parts.add(part)
            }
        }
        if (parts.isEmpty()) return null
        val root = root(context)
        var file = root
        for (p in parts) file = File(file, p)
        val base = root.canonicalPath
        val real = file.canonicalPath
        return if (real.startsWith("$base/")) file else null
    }
}
