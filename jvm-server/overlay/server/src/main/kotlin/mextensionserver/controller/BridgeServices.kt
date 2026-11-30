package mextensionserver.controller

import com.fasterxml.jackson.databind.JsonNode
import mextensionserver.impl.MExtensionServerLoader
import mextensionserver.impl.MihonInvoker
import mextensionserver.model.DataBody
import ostrel.jvmserver.calls.CallRunner
import java.io.File
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/** What the loopback socket needs from the extension side; tests replace it with a fake. */
interface ExtensionHost {
    /** Loads the APK and returns its descriptor: name, versionName, versionCode and `sources` (key, name, lang, homeUrl). */
    fun load(
        pkg: String,
        apk: ByteArray,
    ): JsonNode

    fun unload(pkg: String)

    /** Reads an APK without running any of its code (the signer only from a verified signature) and describes it. */
    fun inspect(file: File): JsonNode = ApkInspector.toJson(ApkInspector.inspect(file))

    /** Runs one translated call and returns the extension's own answer. Unknown packages throw [PackageNotLoadedException]. */
    fun call(
        pkg: String,
        sourceKey: String?,
        call: RpcMapping.Call,
    ): JsonNode
}

class PackageNotLoadedException(
    pkg: String,
) : IllegalStateException("package $pkg is not loaded")

/** One per launch: the call runner, the pool that keeps socket threads free, the shared io folder and the extension host. */
class BridgeServices(
    val host: ExtensionHost,
    val ioDir: File,
    maxCalls: Int = 4,
    maxAbandoned: Int = 2,
    /** Where private copies of APKs are made for checking: outside the shared folder. */
    val privateDir: File = File(ioDir.absoluteFile.parentFile, "jvm-private"),
) : AutoCloseable {
    val maxCalls = maxCalls

    init {
        // Names are answered with a token for the asking call; a cached answer would hand one call's token to another.
        if (mextensionserver.net.LoopbackNet.loopbackOnly) mextensionserver.net.LoopbackResolverProvider.verifyNoNameCache()
    }
    val runner = CallRunner(maxCalls, maxAbandoned)

    /** Runs the blocking parts of requests so the socket's own thread only reads and writes. */
    val pool: ExecutorService =
        Executors.newCachedThreadPool { r -> Thread(r, "bridge-rpc").apply { isDaemon = true } }

    /** Runs the periodic status push. */
    val scheduler: java.util.concurrent.ScheduledExecutorService =
        Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "bridge-status").apply { isDaemon = true } }

    override fun close() {
        runner.close()
        pool.shutdownNow()
        scheduler.shutdownNow()
    }
}

/** The real host: extensions loaded and called through the server's own loader. */
class LoaderExtensionHost : ExtensionHost {
    private val handles = ConcurrentHashMap<String, String>()

    /** The APK of each loaded package, to start it again after a setting changed (some extensions read settings only at start). */
    private val apks = ConcurrentHashMap<String, ByteArray>()
    private val mapper = JsonResponses.mapper

    override fun load(
        pkg: String,
        apk: ByteArray,
    ): JsonNode {
        val invocation =
            MExtensionServerLoader.invokeWithExtension(Base64.getEncoder().encodeToString(apk), null) { ext ->
                // the extension's classes are known by their loader from here on
                ext.sources.firstOrNull()?.javaClass?.classLoader?.let { mextensionserver.net.PackageLoaders.register(it, pkg) }
                MihonInvoker.invokeMethod(ext, DataBody(method = "extensionInfo"))
            }
        handles[pkg] = invocation.extensionId
        apks[pkg] = apk
        val d = mapper.valueToTree<JsonNode>(invocation.result)
        val out = mapper.createObjectNode()
        out.put("name", d.path("name").asText(""))
        out.put("versionName", d.path("versionName").asText(""))
        out.put("versionCode", d.path("versionCode").asInt(0))
        val sources = out.putArray("sources")
        for (s in d.path("sources")) {
            val o = sources.addObject()
            o.put("key", s.path("id").asText(""))
            o.put("name", s.path("name").asText(""))
            o.put("lang", s.path("lang").asText(""))
            s
                .path("baseUrl")
                .asText("")
                .takeIf { it.isNotEmpty() }
                ?.let { o.put("homeUrl", it) }
        }
        return out
    }

    override fun unload(pkg: String) {
        handles.remove(pkg)
        apks.remove(pkg)
    }

    override fun call(
        pkg: String,
        sourceKey: String?,
        call: RpcMapping.Call,
    ): JsonNode {
        val handle = handles[pkg] ?: throw PackageNotLoadedException(pkg)
        if (call.extensionMethod == "fetchImage") return fetchImage(handle, sourceKey, call)
        if (call.extensionMethod == "settings" || call.extensionMethod == "setPreference") return settings(pkg, handle, sourceKey, call)
        val data =
            DataBody(
                method = call.extensionMethod,
                page = call.page,
                search = call.search,
                mangaData = call.mangaData,
                chapterData = call.chapterData,
                sourceId = sourceKey,
            )
        val result =
            MExtensionServerLoader
                .invokeWithExtension(null, handle) { ext ->
                    val source = MihonInvoker.selectSource(ext.sources, data)
                    MihonInvoker.preparePreferences(data, source)
                    MihonInvoker.invokeMethod(ext, data)
                }.result
        return mapper.valueToTree(result)
    }

    /** The extension's preference screen, or one change to it (J3.11). */
    private fun settings(
        pkg: String,
        handle: String,
        sourceKey: String?,
        call: RpcMapping.Call,
    ): JsonNode {
        val answer =
        MExtensionServerLoader
            .invokeWithExtension(null, handle) { ext ->
                val source = MihonInvoker.selectSource(ext.sources, DataBody(method = call.extensionMethod, sourceId = sourceKey))
                if (source !is eu.kanade.tachiyomi.source.Source) throw RpcMapping.UnsupportedMethod("this source has no settings")
                if (call.extensionMethod == "settings") {
                    SettingsBridge.definitions(source)
                } else {
                    SettingsBridge.set(source, call.preferenceKey!!, call.preferenceValue!!)
                    mapper.createObjectNode()
                }
            }.result
        // Android asks for an app restart after some settings change; here that is starting the package again.
        if (call.extensionMethod == "setPreference") {
            apks[pkg]?.let { MExtensionServerLoader.reload(it) }
            // the started-again extension has a new class loader
            MExtensionServerLoader.invokeWithExtension(null, handle) { ext ->
                ext.sources.firstOrNull()?.javaClass?.classLoader?.let { mextensionserver.net.PackageLoaders.register(it, pkg) }
            }
        }
        return answer
    }

    /** The extension builds the request (its headers and any address rewriting), its client runs it (descrambling interceptors included). */
    private fun fetchImage(
        handle: String,
        sourceKey: String?,
        call: RpcMapping.Call,
    ): JsonNode {
        val ioDir = mextensionserver.net.LoopbackNet.ioDir ?: throw IllegalStateException("no shared folder")
        val data = DataBody(method = "fetchImage", sourceId = sourceKey)
        val fetched =
            MExtensionServerLoader
                .invokeWithExtension(null, handle) { ext ->
                    val source = MihonInvoker.selectSource(ext.sources, data)
                    if (source !is eu.kanade.tachiyomi.source.online.HttpSource) {
                        throw RpcMapping.UnsupportedMethod(
                            "this source has no image client",
                        )
                    }
                    val url = call.imageUrl!!
                    val own =
                        source.imageRequest(
                            eu.kanade.tachiyomi.source.model
                                .Page(0, url, url),
                        )
                    val builder = own.newBuilder()
                    call.imageHeaders.forEach { (k, v) -> if (own.header(k) == null) builder.header(k, v) }
                    ImageFetcher.fetch(source.client, builder.build(), ioDir)
                }.result
        return mapper.createObjectNode().put("file", fetched.file.name).put("mime", fetched.mime)
    }
}
