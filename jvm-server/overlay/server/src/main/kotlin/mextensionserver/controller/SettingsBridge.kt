package mextensionserver.controller

import android.app.Application
import androidx.preference.CheckBoxPreference
import androidx.preference.EditTextPreference
import androidx.preference.ListPreference
import androidx.preference.MultiSelectListPreference
import androidx.preference.Preference
import androidx.preference.PreferenceScreen
import androidx.preference.SwitchPreferenceCompat
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.ArrayNode
import com.fasterxml.jackson.databind.node.JsonNodeFactory
import eu.kanade.tachiyomi.source.ConfigurableSource
import eu.kanade.tachiyomi.source.Source
import uy.kohesive.injekt.Injekt
import uy.kohesive.injekt.api.get

/**
 * An extension's preference screen as the host's setting definitions, and a changed value written back (J3.11).
 *
 * The values live where the extension itself reads them: its SharedPreferences for the source (a file under the data
 * directory, `settings/source_<id>.xml`, kept across reloads and launches), so the next call sees a change without the
 * host sending anything with it. The host also keeps its own copy and pushes it after a launch with `setPreference`.
 */
object SettingsBridge {
    private val f = JsonNodeFactory.instance
    private val secretWords = Regex("pass(word|wd|phrase)?\\b|token|secret|api[ _-]?key|apikey|credential", RegexOption.IGNORE_CASE)

    private const val MAX_SETTINGS = 100
    private val plainKey = Regex("[A-Za-z0-9_.-]{1,64}")

    /**
     * The host only accepts plain keys (letters, digits, `_ . -`, at most 64) while extensions use their titles as keys
     * ("Server URL Address"). A key that is not plain is replaced by `k_` and 24 hex digits of its SHA-256: stable, so a
     * value the host stored keeps meeting the same setting.
     */
    fun safeKey(raw: String): String =
        if (plainKey.matches(raw)) {
            raw
        } else {
            "k_" +
                java.security.MessageDigest
                    .getInstance("SHA-256")
                    .digest(raw.toByteArray(Charsets.UTF_8))
                    .joinToString("") { "%02x".format(it) }
                    .take(24)
        }

    private val context: Application
        get() = Injekt.get()

    private fun isSecret(p: Preference): Boolean {
        val key = p.key ?: return false
        return p is EditTextPreference && secretWords.containsMatchIn("$key ${p.title ?: ""}")
    }

    private fun screenOf(source: Source): PreferenceScreen? {
        if (source !is ConfigurableSource) return null
        val name = "source_${source.id}"
        val screen = PreferenceScreen(context)
        screen.setSharedPreferences(context.getSharedPreferences(name, 0))
        source.setupPreferenceScreen(screen)
        // Secrets stay out of the preference file on disk. A file an earlier version wrote is rewritten at once.
        for (p in screen.preferences) {
            if (!isSecret(p)) continue
            xyz.nulldev.androidcompat.io.sharedprefs.SecretKeys
                .mark(name, p.key)
            (p.currentValue as? String)?.let { p.saveNewValue(it) }
        }
        return screen
    }

    /** One entry per preference the screen offers; kinds the host cannot show are left out. */
    fun definitions(source: Source): JsonNode {
        val out = f.arrayNode()
        val screen = screenOf(source) ?: return out
        for (p in screen.preferences.take(MAX_SETTINGS)) {
            val key = p.key?.takeIf { it.isNotEmpty() } ?: continue
            val title = p.title?.toString()?.takeIf { it.isNotBlank() } ?: key
            val node = f.objectNode()
            when (p) {
                is CheckBoxPreference, is SwitchPreferenceCompat -> {
                    node.put("type", "toggle")
                    (p.currentValue as? Boolean)?.let { node.put("default", it) }
                }
                is EditTextPreference -> {
                    node.put("type", "text")
                    (p.currentValue as? String)?.let { node.put("default", it.take(500)) }
                    if (isSecret(p)) node.put("secret", true)
                }
                is ListPreference -> {
                    node.put("type", "select")
                    options(node, p.entries, p.entryValues) ?: continue
                    (p.currentValue as? String)?.let { node.put("default", it) }
                }
                is MultiSelectListPreference -> {
                    node.put("type", "multi")
                    options(node, p.entries, p.entryValues) ?: continue
                    val chosen = f.arrayNode()
                    (p.currentValue as? Set<*>)?.forEach { chosen.add(it.toString()) }
                    node.set<JsonNode>("default", chosen)
                }
                else -> continue
            }
            node.put("key", safeKey(key))
            node.put("label", title.take(200))
            p.summary?.toString()?.takeIf { it.isNotBlank() }?.let { node.put("summary", it.take(500)) }
            out.add(reorder(node))
        }
        return out
    }

    private fun options(
        node: com.fasterxml.jackson.databind.node.ObjectNode,
        entries: Array<CharSequence>?,
        values: Array<CharSequence>?,
    ): Unit? {
        if (entries == null || values == null || values.isEmpty()) return null
        val list: ArrayNode = node.putArray("options")
        values.forEachIndexed { i, v ->
            list.addObject().put("value", v.toString()).put("label", (entries.getOrNull(i) ?: v).toString())
        }
        return Unit
    }

    /** type, key and label first, as the host's schemas list them (a readable answer; JSON order has no meaning). */
    private fun reorder(node: com.fasterxml.jackson.databind.node.ObjectNode): JsonNode {
        val out = f.objectNode()
        for (name in listOf("type", "key", "label", "summary", "secret", "options", "default")) node.get(name)?.let { out.set<JsonNode>(name, it) }
        return out
    }

    /** Writes [value] for [key], asking the extension's own change listener first, as the settings screen would. */
    fun set(
        source: Source,
        key: String,
        value: JsonNode,
    ) {
        val screen = screenOf(source) ?: throw RpcMapping.BadArguments("this source has no settings")
        val p: Preference = screen.preferences.firstOrNull { it.key != null && safeKey(it.key) == key } ?: throw RpcMapping.BadArguments("the source has no setting named \"$key\"")
        val typed: Any =
            when (p) {
                is CheckBoxPreference, is SwitchPreferenceCompat -> {
                    if (!value.isBoolean) throw RpcMapping.BadArguments("\"$key\" takes true or false")
                    value.asBoolean()
                }
                is EditTextPreference -> {
                    if (!value.isTextual || value.asText().length > 500) throw RpcMapping.BadArguments("\"$key\" takes text of at most 500 characters")
                    value.asText()
                }
                is ListPreference -> {
                    val v = value.takeIf { it.isTextual }?.asText()
                    if (v == null || p.findIndexOfValue(v) < 0) throw RpcMapping.BadArguments("\"${key}\" takes one of the listed values")
                    v
                }
                is MultiSelectListPreference -> {
                    val allowed = p.entryValues?.map { it.toString() }.orEmpty().toSet()
                    val v = value.takeIf { it.isArray }?.map { it.asText() }
                    if (v == null || !allowed.containsAll(v) || value.any { !it.isTextual }) throw RpcMapping.BadArguments("\"${key}\" takes a list of the listed values")
                    v.toSet()
                }
                else -> throw RpcMapping.BadArguments("\"$key\" cannot be changed from here")
            }
        // AndroidX asks the listener first; a false answer can mean it normalised and saved the value itself.
        if (p.callChangeListener(typed)) p.saveNewValue(typed)
    }
}
