package dev.local.ostrel.x7q4m2.ext

import android.app.Application
import android.content.Context
import androidx.preference.CheckBoxPreference
import androidx.preference.EditTextPreference
import androidx.preference.ListPreference
import androidx.preference.MultiSelectListPreference
import androidx.preference.Preference
import androidx.preference.PreferenceCategory
import androidx.preference.PreferenceGroup
import androidx.preference.PreferenceManager
import androidx.preference.TwoStatePreference
import eu.kanade.tachiyomi.source.ConfigurableSource
import eu.kanade.tachiyomi.source.Source
import eu.kanade.tachiyomi.source.preferenceKey
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/**
 * An extension's own settings screen, read without showing it: the extension fills in a preference screen, and what is on it
 * becomes the app's `SettingDef`s. A value the app sends back is written into the extension's preferences.
 */
object Settings {
    private val plain = Regex("^[A-Za-z0-9_.-]{1,64}$")

    /** Extensions use a setting's title as its key, which the app's key rule rejects: such a key becomes `k_` plus a hash. */
    fun appKey(real: String): String =
        if (plain.matches(real)) real else "k_" + MessageDigest.getInstance("SHA-256").digest(real.toByteArray()).joinToString("") { "%02x".format(it) }.take(24)

    private fun screen(app: Application, s: ConfigurableSource): androidx.preference.PreferenceScreen {
        val pm = PreferenceManager(app)
        pm.sharedPreferencesName = s.preferenceKey()
        pm.sharedPreferencesMode = Context.MODE_PRIVATE
        val screen = pm.createPreferenceScreen(app)
        s.setupPreferenceScreen(screen)
        return screen
    }

    private fun walk(group: PreferenceGroup, out: MutableList<Preference>) {
        for (i in 0 until group.preferenceCount) {
            val p = group.getPreference(i)
            out.add(p)
            if (p is PreferenceGroup) walk(p, out)
        }
    }

    private fun title(p: Preference) = (p.title?.toString() ?: p.key ?: "Setting").take(200).ifBlank { "Setting" }

    fun defs(app: Application, source: Source): JSONArray {
        val cs = source as? ConfigurableSource ?: return JSONArray()
        val out = JSONArray()
        val all = ArrayList<Preference>()
        walk(screen(app, cs), all)
        for (p in all) {
            val key = p.key ?: continue
            val o = JSONObject().put("key", appKey(key)).put("label", title(p))
            p.summary?.toString()?.takeIf { it.isNotBlank() }?.let { o.put("summary", it.take(500)) }
            when (p) {
                is PreferenceCategory -> {
                    out.put(JSONObject().put("type", "header").put("label", title(p)))
                    continue
                }
                is TwoStatePreference -> o.put("type", "toggle").put("default", p.isChecked)
                is EditTextPreference -> {
                    o.put("type", "text").put("default", (p.text ?: "").take(500))
                    if (Regex("password|token|secret|api.?key", RegexOption.IGNORE_CASE).containsMatchIn(key + " " + title(p))) o.put("secret", true)
                }
                is ListPreference -> {
                    val names = p.entries ?: continue
                    val values = p.entryValues ?: continue
                    val opts = JSONArray()
                    for (i in 0 until minOf(names.size, values.size, 200)) opts.put(JSONObject().put("value", values[i].toString().take(200)).put("label", names[i].toString().ifBlank { values[i].toString() }.take(200)))
                    if (opts.length() == 0) continue
                    o.put("type", "select").put("options", opts)
                    p.value?.let { o.put("default", it.take(200)) }
                }
                is MultiSelectListPreference -> {
                    val names = p.entries ?: continue
                    val values = p.entryValues ?: continue
                    val opts = JSONArray()
                    for (i in 0 until minOf(names.size, values.size, 200)) opts.put(JSONObject().put("value", values[i].toString().take(200)).put("label", names[i].toString().ifBlank { values[i].toString() }.take(200)))
                    if (opts.length() == 0) continue
                    o.put("type", "multi").put("options", opts).put("default", JSONArray(p.values.map { it.take(200) }))
                }
                else -> continue
            }
            out.put(o)
        }
        return out
    }

    fun set(app: Application, source: Source, key: String, value: Any?) {
        val cs = source as? ConfigurableSource ?: throw ExtError("unsupported", "this source has no settings")
        val all = ArrayList<Preference>()
        walk(screen(app, cs), all)
        val p = all.firstOrNull { it.key != null && appKey(it.key) == key } ?: throw ExtError("bad_request", "no such setting")
        val prefs = p.sharedPreferences ?: throw ExtError("internal", "the settings cannot be saved")
        val e = prefs.edit()
        when (p) {
            is TwoStatePreference -> e.putBoolean(p.key, value as? Boolean ?: throw ExtError("bad_request", "expected on or off"))
            is EditTextPreference, is ListPreference -> e.putString(p.key, value as? String ?: throw ExtError("bad_request", "expected text"))
            is MultiSelectListPreference -> {
                val a = value as? JSONArray ?: throw ExtError("bad_request", "expected a list")
                e.putStringSet(p.key, (0 until a.length()).map { a.getString(it) }.toSet())
            }
            else -> throw ExtError("bad_request", "this setting cannot be changed")
        }
        e.apply()
    }
}
