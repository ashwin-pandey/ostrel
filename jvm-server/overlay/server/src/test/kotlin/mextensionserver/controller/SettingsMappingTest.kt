package mextensionserver.controller

import com.fasterxml.jackson.databind.ObjectMapper
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/** The `settings` and `setPreference` SDK calls and the keys the host accepts (J3.11). */
class SettingsMappingTest {
    private val json = ObjectMapper()

    @Test
    fun `settings runs the preference screen, setPreference carries the key and value`() {
        val s = RpcMapping.plan("settings", json.readTree("[]")) as RpcMapping.Call
        assertEquals("settings", s.extensionMethod)
        val p = RpcMapping.plan("setPreference", json.readTree("""["server","http://x.example.invalid"]""")) as RpcMapping.Call
        assertEquals("setPreference", p.extensionMethod)
        assertEquals("server", p.preferenceKey)
        assertEquals("http://x.example.invalid", p.preferenceValue!!.asText())
    }

    @Test
    fun `setPreference needs a plain key and exactly a value`() {
        assertFailsWith<RpcMapping.BadArguments> { RpcMapping.plan("setPreference", json.readTree("[]")) }
        assertFailsWith<RpcMapping.BadArguments> { RpcMapping.plan("setPreference", json.readTree("""["k"]""")) }
        assertFailsWith<RpcMapping.BadArguments> { RpcMapping.plan("setPreference", json.readTree("""[1,"v"]""")) }
        assertFailsWith<RpcMapping.BadArguments> { RpcMapping.plan("setPreference", json.readTree("""["k","v","extra"]""")) }
    }

    @Test
    fun `an extension's title used as a key becomes a key the host accepts, the same one every time`() {
        val plain = Regex("[A-Za-z0-9_.-]{1,64}")
        assertEquals("server_url", SettingsBridge.safeKey("server_url"))
        val k = SettingsBridge.safeKey("Server URL Address")
        assertTrue(plain.matches(k), k)
        assertEquals(k, SettingsBridge.safeKey("Server URL Address"))
        assertTrue(SettingsBridge.safeKey("Tracker: Delete downloaded files from Suwayomi when marking chapters as read") != k)
        assertTrue(plain.matches(SettingsBridge.safeKey("x".repeat(200))))
    }
}
