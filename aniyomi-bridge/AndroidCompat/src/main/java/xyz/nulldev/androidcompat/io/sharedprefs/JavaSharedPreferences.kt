package xyz.nulldev.androidcompat.io.sharedprefs

/*
 * Copyright (C) Contributors to the Suwayomi project
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. 
 */

import android.content.SharedPreferences
import com.russhwolf.settings.ExperimentalSettingsApi
import com.russhwolf.settings.ExperimentalSettingsImplementation
import com.russhwolf.settings.PreferencesSettings
import com.russhwolf.settings.serialization.decodeValue
import com.russhwolf.settings.serialization.decodeValueOrNull
import com.russhwolf.settings.serialization.encodeValue
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerializationException
import kotlinx.serialization.builtins.SetSerializer
import kotlinx.serialization.builtins.serializer
import java.util.prefs.PreferenceChangeListener
import java.security.MessageDigest
import java.util.prefs.Preferences

// Lumina: java.util.prefs (the Windows registry) refuses keys over 80 and values over 8192 characters,
// but extensions cache whole chapter lists and tokens in their SharedPreferences. Long keys are hashed
// and long strings are stored in chunks, with a marker in the key's own slot.
private const val CHUNK = 8000
private const val MARK = "~~lumina-chunks~~:"

private fun storeKey(key: String): String =
    if (key.length <= Preferences.MAX_KEY_LENGTH) {
        key
    } else {
        "~" + MessageDigest.getInstance("SHA-1").digest(key.toByteArray()).joinToString("") { "%02x".format(it) }
    }

private fun chunkKey(key: String, i: Int) = storeKey(key).take(60) + "~c$i"

private fun isChunkKey(k: String) = Regex("~c\\d+$").containsMatchIn(k)

internal fun PreferencesSettings.readString(key: String): String? {
    val raw = getStringOrNull(storeKey(key)) ?: return null
    if (!raw.startsWith(MARK)) return raw
    val n = raw.removePrefix(MARK).toIntOrNull() ?: return null
    return buildString { for (i in 0 until n) append(getStringOrNull(chunkKey(key, i)) ?: return null) }
}

internal fun PreferencesSettings.writeString(key: String, value: String) {
    removeString(key)
    if (value.length <= CHUNK && !value.startsWith(MARK)) {
        putString(storeKey(key), value)
        return
    }
    val parts = value.chunked(CHUNK)
    parts.forEachIndexed { i, p -> putString(chunkKey(key, i), p) }
    putString(storeKey(key), MARK + parts.size)
}

internal fun PreferencesSettings.removeString(key: String) {
    val raw = getStringOrNull(storeKey(key))
    if (raw != null && raw.startsWith(MARK)) {
        val n = raw.removePrefix(MARK).toIntOrNull() ?: 0
        for (i in 0 until n) remove(chunkKey(key, i))
    }
    remove(storeKey(key))
}

@OptIn(ExperimentalSettingsImplementation::class, ExperimentalSerializationApi::class, ExperimentalSettingsApi::class)
class JavaSharedPreferences(key: String) : SharedPreferences {
    private val javaPreferences = Preferences.userRoot().node("anitester/$key")
    private val preferences = PreferencesSettings(javaPreferences)
    private val listeners = mutableMapOf<SharedPreferences.OnSharedPreferenceChangeListener, PreferenceChangeListener>()

    override fun getAll(): MutableMap<String, *> {
        return preferences.keys.filterNot(::isChunkKey).associateWith { preferences.readString(it) }.toMutableMap()
    }

    override fun getString(key: String, defValue: String?): String? {
        return runCatching { preferences.readString(key) }.getOrNull() ?: defValue
    }

    override fun getStringSet(key: String, defValues: Set<String>?): Set<String>? {
        try {
            return if (defValues != null) {
                preferences.decodeValue(SetSerializer(String.serializer()), key, defValues)
            } else {
                preferences.decodeValueOrNull(SetSerializer(String.serializer()), key)
            }
        } catch (e: SerializationException) {
            throw ClassCastException("$key was not a StringSet")
        }
    }

    override fun getInt(key: String, defValue: Int): Int {
        return preferences.getInt(key, defValue)
    }

    override fun getLong(key: String, defValue: Long): Long {
        return preferences.getLong(key, defValue)
    }

    override fun getFloat(key: String, defValue: Float): Float {
        return preferences.getFloat(key, defValue)
    }

    override fun getBoolean(key: String, defValue: Boolean): Boolean {
        return preferences.getBoolean(key, defValue)
    }

    override fun contains(key: String): Boolean {
        return storeKey(key) in preferences.keys
    }

    override fun edit(): SharedPreferences.Editor {
        return Editor(preferences)
    }

    class Editor(private val preferences: PreferencesSettings) : SharedPreferences.Editor {
        val itemsToAdd = mutableMapOf<String, Any>()

        override fun putString(key: String, value: String?): SharedPreferences.Editor {
            if (value != null) {
                itemsToAdd[key] = value
            } else {
                remove(key)
            }
            return this
        }

        override fun putStringSet(
            key: String,
            values: MutableSet<String>?,
        ): SharedPreferences.Editor {
            if (values != null) {
                itemsToAdd[key] = values
            } else {
                remove(key)
            }
            return this
        }

        override fun putInt(key: String, value: Int): SharedPreferences.Editor {
            itemsToAdd[key] = value
            return this
        }

        override fun putLong(key: String, value: Long): SharedPreferences.Editor {
            itemsToAdd[key] = value
            return this
        }

        override fun putFloat(key: String, value: Float): SharedPreferences.Editor {
            itemsToAdd[key] = value
            return this
        }

        override fun putBoolean(key: String, value: Boolean): SharedPreferences.Editor {
            itemsToAdd[key] = value
            return this
        }

        override fun remove(key: String): SharedPreferences.Editor {
            itemsToAdd.remove(key)
            preferences.removeString(key)
            return this
        }

        override fun clear(): SharedPreferences.Editor {
            itemsToAdd.clear()
            preferences.clear()
            return this
        }

        override fun commit(): Boolean {
            addToPreferences()
            return true
        }

        override fun apply() {
            addToPreferences()
        }

        private fun addToPreferences() {
            itemsToAdd.forEach { (key, value) ->
                @Suppress("UNCHECKED_CAST")
                when (value) {
                    is Set<*> -> preferences.encodeValue(SetSerializer(String.serializer()), key, value as Set<String>)
                    is String -> preferences.writeString(key, value)
                    is Int -> preferences.putInt(key, value)
                    is Long -> preferences.putLong(key, value)
                    is Float -> preferences.putFloat(key, value)
                    is Double -> preferences.putDouble(key, value)
                    is Boolean -> preferences.putBoolean(key, value)
                }
            }
        }
    }

    override fun registerOnSharedPreferenceChangeListener(
        listener: SharedPreferences.OnSharedPreferenceChangeListener,
    ) {
        val javaListener = PreferenceChangeListener {
            listener.onSharedPreferenceChanged(this, it.key)
        }
        listeners[listener] = javaListener
        javaPreferences.addPreferenceChangeListener(javaListener)
    }

    override fun unregisterOnSharedPreferenceChangeListener(
        listener: SharedPreferences.OnSharedPreferenceChangeListener,
    ) {
        val registeredListener = listeners.remove(listener)
        if (registeredListener != null) {
            javaPreferences.removePreferenceChangeListener(registeredListener)
        }
    }

    fun deleteAll(): Boolean {
        javaPreferences.removeNode()
        return true
    }
}
