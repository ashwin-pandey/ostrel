package dev.local.ostrel.x7q4m2

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * The extension runtime (decision D8) is not part of the Android build yet. This plugin says so plainly: `status` reports
 * `unavailable` and core turns that into a message, and every other call is refused. JavaScript sources work as on iOS.
 */
@CapacitorPlugin(name = "JvmServer")
class JvmServerPlugin : Plugin() {
    @PluginMethod
    fun status(call: PluginCall) {
        call.resolve(JSObject().put("state", "unavailable").put("runtimeEmbedded", false))
    }

    @PluginMethod
    fun start(call: PluginCall) = unavailable(call)

    @PluginMethod
    fun stop(call: PluginCall) = unavailable(call)

    @PluginMethod
    fun call(call: PluginCall) = unavailable(call)

    @PluginMethod
    fun cancel(call: PluginCall) = call.resolve()

    @PluginMethod
    fun installApk(call: PluginCall) = unavailable(call)

    @PluginMethod
    fun inspectApk(call: PluginCall) = unavailable(call)

    @PluginMethod
    fun uninstallApk(call: PluginCall) = unavailable(call)

    @PluginMethod
    fun readLog(call: PluginCall) {
        call.resolve(JSObject().put("text", ""))
    }

    @PluginMethod
    fun log(call: PluginCall) = call.resolve()

    @PluginMethod
    fun netHandler(call: PluginCall) = call.resolve()

    private fun unavailable(call: PluginCall) = call.reject("This build has no extension runtime.", "unavailable")
}
