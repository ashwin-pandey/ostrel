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
) : AutoCloseable {
    val maxCalls = maxCalls
    val runner = CallRunner(maxCalls, maxAbandoned)

    /** Runs the blocking parts of requests so the socket's own thread only reads and writes. */
    val pool: ExecutorService =
        Executors.newCachedThreadPool { r -> Thread(r, "bridge-rpc").apply { isDaemon = true } }

    override fun close() {
        runner.close()
        pool.shutdownNow()
    }
}

/** The real host: extensions loaded and called through the server's own loader. */
class LoaderExtensionHost : ExtensionHost {
    private val handles = ConcurrentHashMap<String, String>()
    private val mapper = JsonResponses.mapper

    override fun load(
        pkg: String,
        apk: ByteArray,
    ): JsonNode {
        val invocation =
            MExtensionServerLoader.invokeWithExtension(Base64.getEncoder().encodeToString(apk), null) { ext ->
                MihonInvoker.invokeMethod(ext, DataBody(method = "extensionInfo"))
            }
        handles[pkg] = invocation.extensionId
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
    }

    override fun call(
        pkg: String,
        sourceKey: String?,
        call: RpcMapping.Call,
    ): JsonNode {
        val handle = handles[pkg] ?: throw PackageNotLoadedException(pkg)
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
}
