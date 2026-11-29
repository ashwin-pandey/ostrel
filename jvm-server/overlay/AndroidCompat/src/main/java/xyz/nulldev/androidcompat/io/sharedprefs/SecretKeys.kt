package xyz.nulldev.androidcompat.io.sharedprefs

import java.util.Properties
import java.util.concurrent.ConcurrentHashMap

/**
 * Preference keys whose values are secrets (passwords, tokens). They stay in memory, where the extension reads them,
 * but are left out of the preference file on disk; the host keeps them in its secret store and sends them again after
 * every launch.
 */
object SecretKeys {
    private val marked = ConcurrentHashMap<String, MutableSet<String>>()

    fun mark(
        prefsName: String,
        key: String,
    ) {
        marked.computeIfAbsent(prefsName) { ConcurrentHashMap.newKeySet() }.add(key)
    }

    /** [properties] as they may be written to disk: without the secret keys of [prefsName]. */
    fun without(
        prefsName: String,
        properties: Properties,
    ): Properties {
        val secret = marked[prefsName] ?: return properties
        val out = Properties()
        for (name in properties.stringPropertyNames()) if (name !in secret) out.setProperty(name, properties.getProperty(name))
        return out
    }
}
