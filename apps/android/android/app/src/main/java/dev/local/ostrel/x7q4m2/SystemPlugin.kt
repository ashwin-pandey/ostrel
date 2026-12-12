package dev.local.ostrel.x7q4m2

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.view.WindowManager
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/** Keep-awake, the system browser, the device model and quit (SystemPlugin.swift on iOS). */
@CapacitorPlugin(name = "System")
class SystemPlugin : Plugin() {
    @PluginMethod
    fun keepAwake(call: PluginCall) {
        val on = call.getBoolean("on") ?: false
        activity.runOnUiThread {
            if (on) activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            call.resolve()
        }
    }

    @PluginMethod
    fun openUrl(call: PluginCall) {
        val url = call.getString("url") ?: return call.reject("url is required")
        val uri = try { Uri.parse(url) } catch (_: Exception) { null }
        // The web layer checks too; this refuses anything but a plain https address with no credentials.
        if (uri == null || uri.scheme != "https" || uri.host.isNullOrEmpty() || uri.userInfo != null) {
            return call.reject("only https addresses can be opened")
        }
        try {
            activity.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            call.resolve()
        } catch (e: Exception) {
            call.reject("no app can open this address")
        }
    }

    /** The model name made to fit the web layer's check (letters, digits and `,._-`), for example `M2010J19SI` or `Pixel_8`. */
    @PluginMethod
    fun deviceModel(call: PluginCall) {
        val model = Build.MODEL.replace(Regex("[^A-Za-z0-9,._-]"), "_").take(40).ifEmpty { "unknown" }
        call.resolve(JSObject().put("model", model))
    }

    @PluginMethod
    fun quit(call: PluginCall) {
        call.resolve()
        activity.runOnUiThread { activity.finishAndRemoveTask() }
    }
}
