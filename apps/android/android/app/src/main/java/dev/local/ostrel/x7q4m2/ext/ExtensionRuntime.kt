package dev.local.ostrel.x7q4m2.ext

import android.app.Application
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import dalvik.system.PathClassLoader
import eu.kanade.tachiyomi.network.NetworkHelper
import eu.kanade.tachiyomi.source.CatalogueSource
import eu.kanade.tachiyomi.source.ConfigurableSource
import eu.kanade.tachiyomi.source.Source
import eu.kanade.tachiyomi.source.SourceFactory
import eu.kanade.tachiyomi.source.model.Page
import eu.kanade.tachiyomi.source.online.HttpSource
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.json.JSONArray
import org.json.JSONObject
import uy.kohesive.injekt.Injekt
import uy.kohesive.injekt.api.addSingleton
import uy.kohesive.injekt.api.get
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

/** A failure the app can tell apart: `code` is one of the protocol's error codes. */
class ExtError(val code: String, message: String) : IOException(message)

/** What was read from an APK without running any of its code. */
class ApkFacts(
    val pkg: String,
    val versionCode: Long,
    val versionName: String,
    val libVersion: Int,
    val signerSha256: String,
    val permissions: List<String>,
    val sourceClasses: List<String>,
    val isFactory: Boolean,
)

/**
 * Loads extension APKs and runs their sources. Everything an extension sees (the source classes, the HTTP client, the
 * preferences) comes from here; everything the app gets back is plain JSON.
 */
class ExtensionRuntime(private val app: Application) {
    private class Loaded(val facts: ApkFacts, val sources: List<Source>)

    private val loaded = ConcurrentHashMap<String, Loaded>()
    private val memos = MemoStore(app)

    init {
        ExtNet.solver = ChallengeSolver(app)
        Injekt.addSingleton<Application>(app)
        Injekt.addSingleton<NetworkHelper>(NetworkHelper(app))
        Injekt.addSingleton<Json>(Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true })
    }

    // ---- reading an APK ------------------------------------------------------------------------------------------

    fun inspect(apk: File): ApkFacts {
        val pm = app.packageManager
        // For a file that is not installed, only GET_SIGNATURES makes the system check the signature; GET_SIGNING_CERTIFICATES adds the detail.
        @Suppress("DEPRECATION")
        val signing = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES or PackageManager.GET_SIGNATURES else PackageManager.GET_SIGNATURES
        val info: PackageInfo = pm.getPackageArchiveInfo(apk.path, PackageManager.GET_META_DATA or PackageManager.GET_PERMISSIONS or PackageManager.GET_CONFIGURATIONS or signing)
            ?: throw ExtError("bad_request", "this file is not an Android package")
        val features = info.reqFeatures?.map { it.name } ?: emptyList()
        if (!features.contains("tachiyomi.extension")) throw ExtError("bad_request", "this package is not an extension")
        val certs: List<ByteArray> = if (Build.VERSION.SDK_INT >= 28) {
            val si = info.signingInfo ?: throw ExtError("bad_request", "the package has no valid signature")
            if (si.hasMultipleSigners()) throw ExtError("bad_request", "the package has more than one signer")
            si.apkContentsSigners.map { it.toByteArray() }
        } else {
            @Suppress("DEPRECATION")
            (info.signatures ?: throw ExtError("bad_request", "the package has no valid signature")).map { it.toByteArray() }
        }
        if (certs.size != 1) throw ExtError("bad_request", "the package must have exactly one signer")
        val signer = MessageDigest.getInstance("SHA-256").digest(certs[0]).joinToString("") { "%02x".format(it) }
        val meta = info.applicationInfo?.metaData
        val declared = meta?.getString("tachiyomi.extension.class")?.takeIf { it.isNotBlank() }
            ?: throw ExtError("bad_request", "the extension names no source class")
        val classes = declared.split(";").map { it.trim() }.filter { it.isNotEmpty() }
            .map { if (it.startsWith(".")) info.packageName + it else it }
        val versionName = info.versionName ?: ""
        val lib = versionName.split(".").let { p -> (p.getOrNull(0)?.toIntOrNull() ?: 0) * 10 + (p.getOrNull(1)?.toIntOrNull() ?: 0) }
        val code = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()
        return ApkFacts(info.packageName, code, versionName, lib, signer, info.requestedPermissions?.toList() ?: emptyList(), classes, meta.getBoolean("tachiyomi.extension.factory", false))
    }

    // ---- loading --------------------------------------------------------------------------------------------------

    private fun instantiate(facts: ApkFacts, apk: File): List<Source> {
        // Android refuses to load code from a file that can be written to.
        apk.setReadOnly()
        val loader = PathClassLoader(apk.path, null, ExtensionRuntime::class.java.classLoader)
        val out = ArrayList<Source>()
        for (name in facts.sourceClasses) {
            val obj = try {
                Class.forName(name, false, loader).getDeclaredConstructor().newInstance()
            } catch (e: Throwable) {
                throw ExtError("source_error", "could not start ${name.substringAfterLast('.')}: ${e.cause?.message ?: e.message ?: e.javaClass.simpleName}")
            }
            when (obj) {
                is SourceFactory -> out.addAll(obj.createSources())
                is Source -> out.add(obj)
                else -> throw ExtError("source_error", "${name.substringAfterLast('.')} is not a source")
            }
        }
        if (out.isEmpty()) throw ExtError("source_error", "the extension has no sources")
        return out
    }

    fun load(facts: ApkFacts, apk: File): List<SourceInfo> {
        val sources = instantiate(facts, apk)
        loaded[facts.pkg] = Loaded(facts, sources)
        return sources.map { s ->
            SourceInfo(s.id.toString(), s.name, s.lang.ifBlank { "all" }, (s as? HttpSource)?.baseUrl?.takeIf { it.startsWith("http") })
        }
    }

    class SourceInfo(val key: String, val name: String, val lang: String, val homeUrl: String?)

    fun unload(pkg: String) {
        loaded.remove(pkg)
    }

    /** Forgets everything remembered for an extension that is being removed. */
    fun forget(pkg: String) = memos.forget(pkg)

    fun isLoaded(pkg: String) = loaded.containsKey(pkg)

    private fun source(pkg: String, key: String?): Source {
        val l = loaded[pkg] ?: throw ExtError("not_loaded", "the extension is not loaded")
        return if (key == null) l.sources.first() else l.sources.firstOrNull { it.id.toString() == key } ?: throw ExtError("not_loaded", "the extension has no such source")
    }

    // ---- calls ----------------------------------------------------------------------------------------------------

    private fun catalogue(s: Source): CatalogueSource = s as? CatalogueSource ?: throw ExtError("unsupported", "this source cannot be browsed")

    private fun imageHeaders(s: Source): Map<String, String> {
        val h = (s as? HttpSource)?.headers ?: return emptyMap()
        val out = LinkedHashMap<String, String>()
        for (i in 0 until h.size) {
            val n = h.name(i)
            if (n.length <= 100 && h.value(i).length <= 2048 && !n.equals("cookie", true)) out[n] = h.value(i)
        }
        return out
    }

    /** Runs one call to completion on the calling thread. The caller supplies the timeout and the interrupt. */
    fun call(pkg: String, sourceKey: String?, method: String, args: JSONArray): Any {
        val s = source(pkg, sourceKey)
        val src = s.id.toString()
        // A series or chapter that comes in without its memo gets the one this extension returned for it.
        when (method) {
            "getMangaDetails", "getChapters", "getMangaUrl" -> args.optJSONObject(0)?.let { memos.restore(pkg, src, "m", it) }
            "getPages", "getChapterUrl" -> args.optJSONObject(0)?.let { memos.restore(pkg, src, "c", it) }
        }
        val result = callInner(s, method, args)
        // ...and what it returns is remembered for the next call.
        when (method) {
            "getPopular", "getLatest", "search" -> (result as? JSONObject)?.optJSONArray("items")?.let { memos.putAll(pkg, src, "m", it) }
            "getMangaDetails" -> (result as? JSONObject)?.let { memos.put(pkg, src, "m", it) }
            "getChapters" -> (result as? JSONArray)?.let { memos.putAll(pkg, src, "c", it) }
        }
        return result
    }

    private fun callInner(s: Source, method: String, args: JSONArray): Any {
        return runBlocking {
            when (method) {
                "getPopular" -> Mapping.mangasPage(catalogue(s).getPopularManga(args.getInt(0)))
                "getLatest" -> Mapping.mangasPage(catalogue(s).getLatestUpdates(args.getInt(0)))
                "search" -> {
                    val c = catalogue(s)
                    val filters = c.getFilterList()
                    Mapping.applyFilterValues(filters, args.optJSONObject(2))
                    Mapping.mangasPage(c.getSearchManga(args.getInt(0), args.optString(1, ""), filters))
                }
                "getFilters" -> Mapping.filterDefs(catalogue(s).getFilterList())
                "getMangaDetails" -> {
                    val given = Mapping.toManga(args.getJSONObject(0))
                    val got = s.getMangaUpdate(given, emptyList(), true, false).manga
                    if (got.url.isEmpty()) got.url = given.url
                    Mapping.manga(got)
                }
                "getChapters" -> Mapping.chapters(s.getMangaUpdate(Mapping.toManga(args.getJSONObject(0)), emptyList(), false, true).chapters)
                "getPages" -> Mapping.pages(s.getPageList(Mapping.toChapter(args.getJSONObject(0))), imageHeaders(s))
                "getImageUrl" -> {
                    val o = args.getJSONObject(0)
                    val http = s as? HttpSource ?: throw ExtError("unsupported", "this source has no image step")
                    http.getImageUrl(Page(o.optInt("index", 0), o.optString("url", ""), o.optString("imageUrl", "").ifEmpty { null }))
                }
                "getMangaUrl" -> (s as? HttpSource ?: throw ExtError("unsupported", "no address")).getMangaUrl(Mapping.toManga(args.getJSONObject(0)))
                "getChapterUrl" -> (s as? HttpSource ?: throw ExtError("unsupported", "no address")).getChapterUrl(Mapping.toChapter(args.getJSONObject(0)))
                "settings" -> Settings.defs(app, s)
                "setPreference" -> {
                    Settings.set(app, s, args.getString(0), args.get(1))
                    JSONObject.NULL
                }
                else -> throw ExtError("unsupported", "the runtime does not know $method")
            }
        }
    }

    /** Fetches an image through the extension (its interceptors run) into `out`. Returns the content type it claims. */
    fun fetchImage(pkg: String, sourceKey: String?, url: String, out: File, limit: Long): String {
        val s = source(pkg, sourceKey) as? HttpSource ?: throw ExtError("unsupported", "this source cannot fetch images")
        return runBlocking {
            val response = s.getImage(Page(0, url, url))
            response.use { r ->
                val body = r.body
                var total = 0L
                body.byteStream().use { input ->
                    out.outputStream().use { o ->
                        val buf = ByteArray(16 * 1024)
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            total += n
                            if (total > limit) throw ExtError("too_large", "the image is too large")
                            o.write(buf, 0, n)
                        }
                    }
                }
                body.contentType()?.let { "${it.type}/${it.subtype}" } ?: "application/octet-stream"
            }
        }
    }

    @Suppress("unused")
    private val keepGet = Injekt.get<Application>()
}
