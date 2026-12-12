package dev.local.ostrel.x7q4m2.ext

import eu.kanade.tachiyomi.source.model.Filter
import eu.kanade.tachiyomi.source.model.FilterList
import eu.kanade.tachiyomi.source.model.MangasPage
import eu.kanade.tachiyomi.source.model.Page
import eu.kanade.tachiyomi.source.model.SChapter
import eu.kanade.tachiyomi.source.model.SManga
import eu.kanade.tachiyomi.source.model.UpdateStrategy
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import org.json.JSONArray
import org.json.JSONObject

/** Turns the extension's objects into the JSON shapes the app validates, and the app's JSON back into extension objects. */
object Mapping {
    private val STATUS = listOf("unknown", "ongoing", "completed", "licensed", "publishingFinished", "cancelled", "hiatus")

    private fun cut(s: String?, n: Int): String? = s?.trim()?.takeIf { it.isNotEmpty() }?.let { if (it.length > n) it.substring(0, n) else it }

    private fun httpUrl(s: String?): String? = s?.trim()?.takeIf { (it.startsWith("http://") || it.startsWith("https://")) && it.length <= 2048 }

    /** The flat bag an extension keeps on a series or chapter: only plain values, at most 20, text up to 500 characters. */
    fun memoOut(m: JsonObject): JSONObject? {
        if (m.isEmpty()) return null
        val o = JSONObject()
        for ((k, v) in m.entries) {
            if (o.length() >= 20 || k.isEmpty() || k.length > 64) continue
            val p = v as? JsonPrimitive ?: continue
            when {
                p.isString -> o.put(k, p.content.take(500))
                p.booleanOrNull != null -> o.put(k, p.booleanOrNull)
                p.doubleOrNull != null && p.doubleOrNull!!.isFinite() -> o.put(k, p.doubleOrNull)
            }
        }
        return o.takeIf { it.length() > 0 }
    }

    fun memoIn(o: JSONObject?): JsonObject {
        if (o == null) return JsonObject(emptyMap())
        val map = HashMap<String, kotlinx.serialization.json.JsonElement>()
        for (k in o.keys()) {
            when (val v = o.get(k)) {
                is String -> map[k] = JsonPrimitive(v)
                is Boolean -> map[k] = JsonPrimitive(v)
                is Number -> map[k] = JsonPrimitive(v)
            }
        }
        return JsonObject(map)
    }

    fun manga(m: SManga): JSONObject {
        val o = JSONObject()
        o.put("key", m.url.take(512))
        o.put("title", cut(m.title, 500) ?: "Untitled")
        httpUrl(m.thumbnail_url)?.let { o.put("coverUrl", it) }
        cut(m.author, 200)?.let { o.put("author", it) }
        cut(m.artist, 200)?.let { o.put("artist", it) }
        cut(m.description, 10_000)?.let { o.put("description", it) }
        o.put("status", STATUS.getOrElse(m.status) { "unknown" })
        m.getGenres()?.map { it.take(100) }?.take(100)?.takeIf { it.isNotEmpty() }?.let { o.put("genres", JSONArray(it)) }
        o.put("updateStrategy", if (m.update_strategy == UpdateStrategy.ONLY_FETCH_ONCE) "once" else "always")
        memoOut(m.memo)?.let { o.put("memo", it) }
        return o
    }

    fun mangasPage(p: MangasPage): JSONObject {
        val items = JSONArray()
        for (m in p.mangas.take(500)) items.put(manga(m))
        return JSONObject().put("items", items).put("hasNext", p.hasNextPage)
    }

    fun chapters(list: List<SChapter>): JSONArray {
        val out = JSONArray()
        for (c in list.take(20_000)) {
            val o = JSONObject()
            o.put("key", c.url.take(512))
            o.put("name", c.name.take(500))
            if (c.chapter_number >= 0f && c.chapter_number.isFinite()) o.put("number", c.chapter_number.toDouble())
            cut(c.scanlator, 200)?.let { o.put("scanlator", it) }
            if (c.date_upload > 0) o.put("uploadedAt", c.date_upload)
            memoOut(c.memo)?.let { o.put("memo", it) }
            out.put(o)
        }
        return out
    }

    fun pages(list: List<Page>, headers: Map<String, String>): JSONArray {
        val out = JSONArray()
        for ((i, p) in list.take(5_000).withIndex()) {
            val image = httpUrl(p.imageUrl)
            val url = httpUrl(p.url) ?: image ?: continue
            val o = JSONObject()
            o.put("index", i)
            o.put("url", url)
            if (image != null) o.put("imageUrl", image)
            if (headers.isNotEmpty()) o.put("headers", JSONObject(headers))
            out.put(o)
        }
        return out
    }

    fun toManga(o: JSONObject): SManga {
        val m = SManga.create()
        m.url = o.getString("key")
        m.title = o.optString("title", "")
        m.thumbnail_url = o.optString("coverUrl", "").ifEmpty { null }
        m.author = o.optString("author", "").ifEmpty { null }
        m.artist = o.optString("artist", "").ifEmpty { null }
        m.description = o.optString("description", "").ifEmpty { null }
        m.status = STATUS.indexOf(o.optString("status", "unknown")).coerceAtLeast(0)
        m.genre = o.optJSONArray("genres")?.let { a -> (0 until a.length()).joinToString(", ") { a.getString(it) } }
        m.update_strategy = if (o.optString("updateStrategy") == "once") UpdateStrategy.ONLY_FETCH_ONCE else UpdateStrategy.ALWAYS_UPDATE
        m.initialized = true
        m.memo = memoIn(o.optJSONObject("memo"))
        return m
    }

    fun toChapter(o: JSONObject): SChapter {
        val c = SChapter.create()
        c.url = o.getString("key")
        c.name = o.optString("name", "")
        c.chapter_number = o.optDouble("number", -1.0).toFloat()
        c.scanlator = o.optString("scanlator", "").ifEmpty { null }
        c.date_upload = o.optLong("uploadedAt", 0)
        c.memo = memoIn(o.optJSONObject("memo"))
        return c
    }

    // ---- filters --------------------------------------------------------------------------------------------------

    private fun opt(value: String, label: String) = JSONObject().put("value", value).put("label", label.ifBlank { value }.take(200))

    private fun options(names: List<String>): JSONArray {
        val a = JSONArray()
        names.take(200).forEachIndexed { i, n -> a.put(opt(i.toString(), n)) }
        return a
    }

    private fun label(f: Filter<*>) = f.name.ifBlank { "Filter" }.take(200)

    /** The filter list as the app's `FilterDef`s. Keys are positions (`f3`, `f3_1`), so they survive any name an extension picks. */
    fun filterDefs(list: FilterList): JSONArray {
        val out = JSONArray()
        list.forEachIndexed { i, f ->
            val key = "f$i"
            when (f) {
                is Filter.Header -> out.put(JSONObject().put("type", "header").put("label", label(f)))
                is Filter.Separator -> out.put(JSONObject().put("type", "separator"))
                is Filter.Select<*> -> if (f.values.isNotEmpty()) out.put(JSONObject().put("type", "select").put("key", key).put("label", label(f)).put("options", options(f.displayValues)).put("default", f.state.toString()))
                is Filter.Text -> out.put(JSONObject().put("type", "text").put("key", key).put("label", label(f)).put("default", f.state.take(500)))
                is Filter.CheckBox -> out.put(JSONObject().put("type", "toggle").put("key", key).put("label", label(f)).put("default", f.state))
                is Filter.TriState -> out.put(JSONObject().put("type", "tristate").put("key", key).put("label", label(f)).put("options", options(listOf(f.name))))
                is Filter.Sort -> if (f.values.isNotEmpty()) {
                    val o = JSONObject().put("type", "sort").put("key", key).put("label", label(f)).put("options", options(f.values.toList()))
                    f.state?.let { o.put("default", JSONObject().put("value", it.index.toString()).put("ascending", it.ascending)) }
                    out.put(o)
                }
                is Filter.Group<*> -> {
                    val items = f.state.filterIsInstance<Filter<*>>()
                    val names = items.map { it.name }
                    when {
                        items.isNotEmpty() && items.all { it is Filter.CheckBox } ->
                            out.put(JSONObject().put("type", "multi").put("key", key).put("label", label(f)).put("options", options(names)))
                        items.isNotEmpty() && items.all { it is Filter.TriState } ->
                            out.put(JSONObject().put("type", "tristate").put("key", key).put("label", label(f)).put("options", options(names)))
                        else -> {
                            out.put(JSONObject().put("type", "header").put("label", label(f)))
                            items.forEachIndexed { j, g ->
                                val k = "${key}_$j"
                                when (g) {
                                    is Filter.Text -> out.put(JSONObject().put("type", "text").put("key", k).put("label", label(g)).put("default", g.state.take(500)))
                                    is Filter.Select<*> -> if (g.values.isNotEmpty()) out.put(JSONObject().put("type", "select").put("key", k).put("label", label(g)).put("options", options(g.displayValues)).put("default", g.state.toString()))
                                    else -> {}
                                }
                            }
                        }
                    }
                }
            }
        }
        return out
    }

    /** Puts the app's chosen values into a fresh filter list, by the same positional keys. Unknown or wrong-typed values are ignored. */
    fun applyFilterValues(list: FilterList, values: JSONObject?) {
        if (values == null) return
        fun strings(a: JSONArray?) = a?.let { (0 until it.length()).map { i -> it.optString(i) } } ?: emptyList()
        list.forEachIndexed { i, f ->
            val key = "f$i"
            val v = values.opt(key)
            when (f) {
                is Filter.Select<*> -> (v as? String)?.toIntOrNull()?.takeIf { it in f.values.indices }?.let { f.state = it }
                is Filter.Text -> (v as? String)?.let { f.state = it }
                is Filter.CheckBox -> (v as? Boolean)?.let { f.state = it }
                is Filter.TriState -> (v as? JSONObject)?.let { o ->
                    f.state = when {
                        strings(o.optJSONArray("include")).contains("0") -> Filter.TriState.STATE_INCLUDE
                        strings(o.optJSONArray("exclude")).contains("0") -> Filter.TriState.STATE_EXCLUDE
                        else -> Filter.TriState.STATE_IGNORE
                    }
                }
                is Filter.Sort -> (v as? JSONObject)?.let { o ->
                    o.optString("value").toIntOrNull()?.takeIf { it in f.values.indices }?.let { f.state = Filter.Sort.Selection(it, o.optBoolean("ascending", true)) }
                }
                is Filter.Group<*> -> {
                    val items = f.state.filterIsInstance<Filter<*>>()
                    when (v) {
                        is JSONArray -> {
                            val on = strings(v).mapNotNull { it.toIntOrNull() }.toSet()
                            items.forEachIndexed { j, g -> if (g is Filter.CheckBox) g.state = j in on }
                        }
                        is JSONObject -> {
                            val inc = strings(v.optJSONArray("include")).mapNotNull { it.toIntOrNull() }.toSet()
                            val exc = strings(v.optJSONArray("exclude")).mapNotNull { it.toIntOrNull() }.toSet()
                            items.forEachIndexed { j, g ->
                                if (g is Filter.TriState) g.state = when (j) {
                                    in inc -> Filter.TriState.STATE_INCLUDE
                                    in exc -> Filter.TriState.STATE_EXCLUDE
                                    else -> Filter.TriState.STATE_IGNORE
                                }
                            }
                        }
                    }
                    items.forEachIndexed { j, g ->
                        val gv = values.opt("${key}_$j")
                        when (g) {
                            is Filter.Text -> (gv as? String)?.let { g.state = it }
                            is Filter.Select<*> -> (gv as? String)?.toIntOrNull()?.takeIf { it in g.values.indices }?.let { g.state = it }
                            else -> {}
                        }
                    }
                }
                else -> {}
            }
        }
    }
}
