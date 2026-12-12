package dev.local.ostrel.x7q4m2

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/** iOS sideloads expire after seven days; an Android install does not, so there is never a countdown to show. */
@CapacitorPlugin(name = "Signing")
class SigningPlugin : Plugin() {
    @PluginMethod
    fun getProvisioningInfo(call: PluginCall) {
        call.resolve(JSObject().put("present", false))
    }
}
