package dev.local.ostrel.x7q4m2

import android.os.StatFs
import android.util.Base64
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption

/**
 * File helpers the web layer cannot do safely itself: atomic replace, reading only the head of a file, free space,
 * backup exclusion and launch arguments. Mirrors DevicePlugin.swift. Every path is relative to the storage root;
 * anything that leaves it rejects with PATH_ESCAPE, a missing file with NOT_FOUND.
 */
@CapacitorPlugin(name = "Device")
class DevicePlugin : Plugin() {
    private val maxHeadBytes = 1 shl 20

    private fun path(call: PluginCall, key: String): File? {
        val value = call.getString(key)
        if (value == null) {
            call.reject("$key is required")
            return null
        }
        val file = StorageRoot.resolve(context, value)
        if (file == null) call.reject("path escapes the storage root: $value", "PATH_ESCAPE")
        return file
    }

    private fun isOutOfSpace(e: Exception): Boolean =
        e is IOException && (e.message?.contains("ENOSPC", true) == true || e.message?.contains("No space left", true) == true)

    @PluginMethod
    fun freeBytes(call: PluginCall) {
        try {
            val dir = StorageRoot.root(context).apply { mkdirs() }
            val stat = StatFs(dir.path)
            call.resolve(JSObject().put("bytes", stat.availableBytes))
        } catch (e: Exception) {
            call.reject("free space failed: ${e.message}")
        }
    }

    @PluginMethod
    fun replace(call: PluginCall) {
        val from = path(call, "from") ?: return
        val to = path(call, "to") ?: return
        if (!from.exists()) return call.reject("source does not exist", "NOT_FOUND")
        try {
            to.parentFile?.mkdirs()
            try {
                Files.move(from.toPath(), to.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
            } catch (_: AtomicMoveNotSupportedException) {
                Files.move(from.toPath(), to.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
            call.resolve()
        } catch (e: Exception) {
            if (isOutOfSpace(e)) call.reject("the device storage is full", "STORAGE_FULL") else call.reject("replace failed: ${e.message}")
        }
    }

    @PluginMethod
    fun readHead(call: PluginCall) {
        val file = path(call, "path") ?: return
        val count = call.getInt("bytes")
        if (count == null || count < 1 || count > maxHeadBytes) return call.reject("bytes must be from 1 to $maxHeadBytes")
        if (!file.isFile) return call.reject("file does not exist", "NOT_FOUND")
        try {
            RandomAccessFile(file, "r").use { f ->
                val buffer = ByteArray(minOf(count.toLong(), f.length()).toInt())
                f.readFully(buffer)
                call.resolve(JSObject().put("dataBase64", Base64.encodeToString(buffer, Base64.NO_WRAP)))
            }
        } catch (e: Exception) {
            call.reject("read failed: ${e.message}")
        }
    }

    /** Android has no per-file backup flag. The app opts out of cloud and device backups as a whole (allowBackup=false), so the folder is covered. */
    @PluginMethod
    fun excludeFromBackup(call: PluginCall) {
        val file = path(call, "path") ?: return
        if (!file.exists()) return call.reject("path does not exist", "NOT_FOUND")
        call.resolve()
    }

    @PluginMethod
    fun launchArgs(call: PluginCall) {
        call.resolve(JSObject().put("args", JSArray()))
    }
}
