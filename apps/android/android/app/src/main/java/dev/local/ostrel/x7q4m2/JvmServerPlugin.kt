package dev.local.ostrel.x7q4m2

import android.app.Application
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import dev.local.ostrel.x7q4m2.ext.ApkFacts
import dev.local.ostrel.x7q4m2.ext.ExtError
import dev.local.ostrel.x7q4m2.ext.ExtensionRuntime
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * The Android extension runtime (decision D8) as a Capacitor plugin: the same surface the web layer uses on iOS, answered by
 * extensions loaded straight into this app. Calls run on their own threads with a time limit; a call that will not stop
 * is abandoned, and when too many are stuck the runtime asks for the app to be reopened.
 */
@CapacitorPlugin(name = "JvmServer")
class JvmServerPlugin : Plugin() {
    private class Running(val settled: AtomicBoolean, val future: java.util.concurrent.Future<*>)

    private val maxCalls = 4
    private val maxAbandoned = 8
    private val maxImageBytes = 50L * 1024 * 1024
    private val pool = Executors.newCachedThreadPool { r -> Thread(r, "ostrel-ext-call").apply { isDaemon = true } }
    private val timers = ScheduledThreadPoolExecutor(1) { r -> Thread(r, "ostrel-ext-timer").apply { isDaemon = true } }
    private val active = ConcurrentHashMap<String, Running>()
    private val slots = AtomicInteger(0)
    private val abandoned = AtomicInteger(0)
    private val log = ArrayDeque<String>()
    private val launchId = UUID.randomUUID().toString()
    @Volatile private var runtime: ExtensionRuntime? = null
    @Volatile private var started = false
    @Volatile private var lastError: String? = null

    private val app: Application get() = context.applicationContext as Application
    private fun extDir() = File(app.filesDir, "extensions").apply { mkdirs() }
    private fun ioDir() = File(app.cacheDir, "ext-io").apply { mkdirs() }

    private fun note(text: String) {
        synchronized(log) {
            log.addLast(text.take(300))
            while (log.size > 300) log.removeFirst()
        }
    }

    private fun rt(): ExtensionRuntime {
        runtime?.let { return it }
        synchronized(this) {
            return runtime ?: ExtensionRuntime(app).also {
                dev.local.ostrel.x7q4m2.ext.ExtensionThreadGuard.install { note(it) }
                if (app.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0) dev.local.ostrel.x7q4m2.ext.ExtNet.trace = { note(it) }
                runtime = it
            }
        }
    }

    private fun fail(call: PluginCall, e: Throwable) {
        val code = when (e) {
            is ExtError -> e.code
            is java.net.SocketTimeoutException, is InterruptedException -> "timeout"
            is dev.local.ostrel.x7q4m2.ext.ExtNet.BlockedAddress -> "blocked"
            is IOException -> "net_error"
            else -> "source_error"
        }
        val msg = (e.message ?: e.javaClass.simpleName).take(500)
        note("error code=$code")
        call.reject(msg, code)
    }

    // ---- state ----------------------------------------------------------------------------------------------------

    @PluginMethod
    fun status(call: PluginCall) {
        val r = Runtime.getRuntime()
        val needsRelaunch = abandoned.get() >= maxAbandoned
        val state = when {
            needsRelaunch -> "needsRelaunch"
            started -> "running"
            else -> "stopped"
        }
        val o = JSObject().put("state", state).put("runtimeEmbedded", true).put("restartNeeded", needsRelaunch)
            .put("heapMB", (r.maxMemory() / 1048576L).toInt())
            .put("footprintMB", ((r.totalMemory() - r.freeMemory()) / 1048576L).toInt())
            .put("availableMB", ((r.maxMemory() - (r.totalMemory() - r.freeMemory())) / 1048576L).toInt())
            .put("launchId", launchId).put("serverVersion", "android-1").put("maxCalls", maxCalls)
        if (needsRelaunch) o.put("detail", "Close and reopen Ostrel to use Android extensions.")
        lastError?.takeIf { !started }?.let { o.put("detail", it) }
        call.resolve(o)
    }

    @PluginMethod
    fun start(call: PluginCall) {
        try {
            rt()
            started = true
            lastError = null
            call.resolve(JSObject().put("state", "running").put("heapMB", (Runtime.getRuntime().maxMemory() / 1048576L).toInt()))
        } catch (e: Throwable) {
            lastError = "The extension runtime could not start."
            fail(call, e)
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        started = false
        call.resolve(JSObject().put("state", "stopped"))
    }

    // ---- reading and installing APKs ------------------------------------------------------------------------------

    private fun appFile(path: String): File = StorageRoot.resolve(context, path) ?: throw ExtError("bad_request", "that path is not inside the app's storage")

    private fun sha256(f: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        f.inputStream().use { i ->
            val b = ByteArray(64 * 1024)
            while (true) {
                val n = i.read(b)
                if (n < 0) break
                md.update(b, 0, n)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    private fun facts(f: ApkFacts, sources: List<ExtensionRuntime.SourceInfo>): JSObject {
        val src = JSArray()
        for (s in sources) {
            val o = JSObject().put("key", s.key).put("name", s.name).put("lang", s.lang)
            s.homeUrl?.let { o.put("homeUrl", it) }
            src.put(o)
        }
        return JSObject().put("pkg", f.pkg).put("versionCode", f.versionCode).put("versionName", f.versionName).put("libVersion", f.libVersion)
            .put("signerSha256", f.signerSha256).put("androidPermissions", JSArray(f.permissions)).put("sources", src)
    }

    @PluginMethod
    fun inspectApk(call: PluginCall) {
        val path = call.getString("path") ?: return call.reject("missing path", "bad_request")
        pool.execute {
            try {
                call.resolve(JSObject().put("value", facts(rt().inspect(appFile(path)), emptyList())))
            } catch (e: Throwable) {
                fail(call, e)
            }
        }
    }

    @PluginMethod
    fun installApk(call: PluginCall) {
        val path = call.getString("path") ?: return call.reject("missing path", "bad_request")
        val sha = call.getString("sha256") ?: return call.reject("missing sha256", "bad_request")
        val pkg = call.getString("pkg") ?: return call.reject("missing pkg", "bad_request")
        pool.execute {
            try {
                val src = appFile(path)
                if (!sha256(src).equals(sha, ignoreCase = true)) throw ExtError("bad_request", "the file does not match its checksum")
                val r = rt()
                val f = r.inspect(src)
                if (f.pkg != pkg) throw ExtError("bad_request", "the package inside is not the one asked for")
                val dest = File(extDir(), "${f.pkg}.apk")
                if (dest.exists()) {
                    r.unload(f.pkg)
                    dest.setWritable(true)
                    dest.delete()
                }
                src.copyTo(dest)
                val sources = try {
                    r.load(f, dest)
                } catch (e: Throwable) {
                    dest.setWritable(true)
                    dest.delete()
                    throw e
                }
                note("installed sources=${sources.size}")
                call.resolve(JSObject().put("value", facts(f, sources)))
            } catch (e: Throwable) {
                fail(call, e)
            }
        }
    }

    @PluginMethod
    fun uninstallApk(call: PluginCall) {
        val pkg = call.getString("pkg") ?: return call.reject("missing pkg", "bad_request")
        if (!Regex("^[A-Za-z0-9._-]{1,128}$").matches(pkg)) return call.reject("bad package", "bad_request")
        runtime?.unload(pkg)
        runtime?.forget(pkg)
        File(extDir(), "$pkg.apk").let { it.setWritable(true); it.delete() }
        call.resolve()
    }

    /** An installed extension that this launch has not loaded yet (the app was restarted since). */
    private fun ensureLoaded(pkg: String) {
        val r = rt()
        if (r.isLoaded(pkg)) return
        val f = File(extDir(), "$pkg.apk")
        if (!f.isFile) throw ExtError("not_loaded", "the extension is not installed")
        synchronized(r) {
            if (!r.isLoaded(pkg)) r.load(r.inspect(f), f)
        }
    }

    // ---- calls ----------------------------------------------------------------------------------------------------

    @PluginMethod
    fun call(call: PluginCall) {
        val key = call.getString("key") ?: return call.reject("missing key", "bad_request")
        val pkg = call.getString("pkg") ?: return call.reject("missing pkg", "bad_request")
        val method = call.getString("method") ?: return call.reject("missing method", "bad_request")
        val sourceKey = call.getString("sourceKey")
        val args = call.getArray("args") ?: JSArray()
        val timeoutMs = (call.getLong("timeoutMs") ?: 120_000L).coerceIn(1_000L, 120_000L)
        if (abandoned.get() >= maxAbandoned) return call.reject("Close and reopen Ostrel to use Android extensions.", "overloaded")
        if (active.containsKey(key)) return call.reject("a call with this id is already running", "bad_request")
        if (dev.local.ostrel.x7q4m2.ext.ExtNet.trace != null) note("call $method args=${args.toString().take(400)}")
        val settled = AtomicBoolean(false)
        val settle = { fn: () -> Unit -> if (settled.compareAndSet(false, true)) fn() }
        val future = pool.submit {
            slots.incrementAndGet()
            try {
                ensureLoaded(pkg)
                val value: Any = if (method == "fetchImage") fetchImage(pkg, sourceKey, args) else rt().call(pkg, sourceKey, method, args)
                settle { call.resolve(JSObject().put("value", value)) }
            } catch (e: Throwable) {
                settle { fail(call, e) }
            } finally {
                slots.decrementAndGet()
                active.remove(key)
            }
        }
        active[key] = Running(settled, future)
        timers.schedule({
            if (!future.isDone) {
                settle { call.reject("the extension took too long", "timeout") }
                future.cancel(true)
                // A thread that ignores the interrupt stays behind; once too many have, the app must be reopened.
                abandon(future, key)
            }
        }, timeoutMs, TimeUnit.MILLISECONDS)
    }

    @PluginMethod
    fun cancel(call: PluginCall) {
        val key = call.getString("key")
        active[key]?.let { r ->
            if (r.settled.compareAndSet(false, true)) {
                r.future.cancel(true)
                abandon(r.future, key ?: "")
            }
        }
        call.resolve()
    }

    /**
     * A call that ignored the interrupt keeps its thread. It is counted while it runs and forgotten the moment it ends, so a slow
     * extension that finishes late costs nothing; only threads that really never return add up (and then the app must be reopened).
     */
    private fun abandon(future: java.util.concurrent.Future<*>, key: String) {
        timers.schedule({
            if (future.isDone) {
                active.remove(key)
                return@schedule
            }
            abandoned.incrementAndGet()
            fun watch() {
                if (future.isDone) {
                    abandoned.decrementAndGet()
                    active.remove(key)
                } else {
                    timers.schedule({ watch() }, 5, TimeUnit.SECONDS)
                }
            }
            watch()
        }, 5, TimeUnit.SECONDS)
    }

    private fun fetchImage(pkg: String, sourceKey: String?, args: JSONArray): JSONObject {
        val url = args.getJSONObject(0).getString("url")
        val name = UUID.randomUUID().toString()
        val out = File(ioDir(), name)
        try {
            val mime = rt().fetchImage(pkg, sourceKey, url, out, maxImageBytes)
            return JSONObject().put("file", name).put("mime", mime)
        } catch (e: Throwable) {
            out.delete()
            throw e
        }
    }

    @PluginMethod
    fun takeFile(call: PluginCall) {
        val file = call.getString("file") ?: return call.reject("missing file", "bad_request")
        val to = call.getString("to") ?: return call.reject("missing to", "bad_request")
        if (!Regex("^[A-Za-z0-9_.-]{1,64}$").matches(file) || file.all { it == '.' }) return call.reject("bad file name", "bad_request")
        try {
            val src = File(ioDir(), file)
            if (!src.isFile) throw ExtError("bad_request", "no such file")
            val dest = StorageRoot.resolve(context, to) ?: throw ExtError("bad_request", "that path is not inside the app's storage")
            dest.parentFile?.mkdirs()
            if (!src.renameTo(dest)) {
                src.copyTo(dest, overwrite = true)
                src.delete()
            }
            call.resolve()
        } catch (e: Throwable) {
            fail(call, e)
        }
    }

    // ---- diagnostics and the parts only the iOS runtime needs ------------------------------------------------------

    @PluginMethod
    fun readLog(call: PluginCall) {
        val n = (call.getInt("lines") ?: 200).coerceIn(1, 300)
        val text = synchronized(log) { log.toList().takeLast(n).joinToString("\n") }
        call.resolve(JSObject().put("text", text))
    }

    @PluginMethod
    fun log(call: PluginCall) {
        call.getString("text")?.let { note(it) }
        call.resolve()
    }

    // Extension network traffic goes through the runtime's own client, which holds the same address rules; nothing is relayed.
    @PluginMethod
    fun netHandler(call: PluginCall) = call.resolve()

    @PluginMethod
    fun netReply(call: PluginCall) = call.resolve()

    @PluginMethod
    fun netFail(call: PluginCall) = call.resolve()

    @PluginMethod
    fun webSolvedAck(call: PluginCall) = call.resolve()
}
