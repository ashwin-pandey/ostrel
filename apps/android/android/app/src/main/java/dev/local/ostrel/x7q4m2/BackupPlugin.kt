package dev.local.ostrel.x7q4m2

import android.app.Activity
import android.content.Intent
import android.provider.OpenableColumns
import android.util.Base64
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File

/** The share sheet and the document picker (BackupPlugin.swift on iOS). A backup is text, never content: files are capped at 20 MB. */
@CapacitorPlugin(name = "Backup")
class BackupPlugin : Plugin() {
    private val maxBytes = 20 * 1024 * 1024

    @PluginMethod
    fun shareFile(call: PluginCall) {
        val name = call.getString("name")
        val mime = call.getString("mime")
        val data = call.getString("dataBase64")
        if (name == null || mime == null || data == null) return call.reject("name, mime and dataBase64 are required")
        if (!Regex("^[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+$").matches(mime)) return call.reject("mime is not valid")
        if ((data.length.toLong() * 3) / 4 > maxBytes) return call.reject("the file is too large to share")
        try {
            val dir = File(context.cacheDir, "share").apply { mkdirs() }
            // Old files go first: a shared backup must not stay on the phone for longer than the hour it takes to send it.
            dir.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 3_600_000 }?.forEach { it.delete() }
            val safe = name.substringAfterLast('/').replace(Regex("[^A-Za-z0-9._ -]"), "_").take(100).ifEmpty { "backup" }
            val file = File(dir, safe)
            file.writeBytes(Base64.decode(data, Base64.DEFAULT))
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
            val send = Intent(Intent.ACTION_SEND).apply {
                type = mime
                putExtra(Intent.EXTRA_STREAM, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            activity.startActivity(Intent.createChooser(send, null))
            call.resolve()
        } catch (e: Exception) {
            call.reject("could not share the file")
        }
    }

    @PluginMethod
    fun pickFile(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
        }
        startActivityForResult(call, intent, "pickResult")
    }

    @ActivityCallback
    private fun pickResult(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) return call.resolve(JSObject().put("cancelled", true))
        try {
            var name = "backup"
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) c.getString(0)?.let { name = it }
            }
            val bytes = context.contentResolver.openInputStream(uri)?.use { input ->
                val out = java.io.ByteArrayOutputStream()
                val buf = ByteArray(32 * 1024)
                var total = 0
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    total += n
                    if (total > maxBytes) return call.reject("the file is too large to be a backup")
                    out.write(buf, 0, n)
                }
                out.toByteArray()
            } ?: return call.reject("could not read the file")
            call.resolve(JSObject().put("name", name).put("dataBase64", Base64.encodeToString(bytes, Base64.NO_WRAP)))
        } catch (e: Exception) {
            call.reject("could not read the file")
        }
    }
}
