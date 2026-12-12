package dev.local.ostrel.x7q4m2

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.security.SecureRandom

/** Encrypted preferences whose key lives in the Android Keystore. The app opts out of backups, so a copy of the file cannot be restored elsewhere. */
object KeystorePrefs {
    fun open(context: Context, fileName: String): SharedPreferences {
        val master = MasterKey.Builder(context).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build()
        return EncryptedSharedPreferences.create(
            context,
            fileName,
            master,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }
}

/** SecretPort over the Android Keystore (SecretsPlugin.swift on iOS). A missing key is not an error; every other failure rejects. */
@CapacitorPlugin(name = "Secrets")
class SecretsPlugin : Plugin() {
    private val prefs by lazy { KeystorePrefs.open(context, "ostrel_secrets") }

    @PluginMethod
    fun get(call: PluginCall) {
        val key = call.getString("key")
        if (key.isNullOrEmpty()) return call.reject("key is required")
        try {
            val value = prefs.getString(key, null)
            call.resolve(JSObject().put("value", value ?: JSObject.NULL))
        } catch (e: Exception) {
            call.reject("keystore read failed")
        }
    }

    @PluginMethod
    fun set(call: PluginCall) {
        val key = call.getString("key")
        if (key.isNullOrEmpty()) return call.reject("key is required")
        val value = call.getString("value") ?: return call.reject("value is required")
        try {
            if (prefs.edit().putString(key, value).commit()) call.resolve() else call.reject("keystore write failed")
        } catch (e: Exception) {
            call.reject("keystore write failed")
        }
    }

    @PluginMethod
    fun delete(call: PluginCall) {
        val key = call.getString("key")
        if (key.isNullOrEmpty()) return call.reject("key is required")
        try {
            if (prefs.edit().remove(key).commit()) call.resolve() else call.reject("keystore delete failed")
        } catch (e: Exception) {
            call.reject("keystore delete failed")
        }
    }
}

/** 32 random bytes as 64 lower-case hex characters, the form the database passphrase takes (decision D9). */
object DbKey {
    /** The SQLite plugin keeps its passphrase in this file under this key; writing it here lets the plugin open the file without the key passing through JavaScript. */
    const val PREFS_FILE = "sqlite_encrypted_shared_prefs"
    const val ENTRY = "secret"

    fun generate(): String {
        val bytes = ByteArray(32)
        SecureRandom().nextBytes(bytes)
        return bytes.joinToString("") { "%02x".format(it) }
    }
}
