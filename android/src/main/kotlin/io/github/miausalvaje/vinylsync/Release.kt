package io.github.miausalvaje.vinylsync

import org.json.JSONObject

internal data class Release(val code: Long, val name: String, val size: Long, val sha256: String, val notes: String)

private const val MAX_APK_BYTES = 100L * 1024 * 1024

/**
 * Reads the version.json of a GitHub release. Null when it is not newer than the installed one;
 * throws when it is malformed or belongs to another app.
 */
internal fun parseRelease(text: String, packageName: String, installed: Long): Release? {
    val json = JSONObject(text)
    require(json.getString("package") == packageName) { "Another package" }
    val release = Release(
        code = json.getLong("versionCode"),
        name = json.getString("versionName"),
        size = json.getLong("size"),
        sha256 = json.getString("sha256").lowercase(),
        notes = json.optString("notes").take(1000),
    )
    // The name becomes part of the download address.
    require(Regex("[0-9]+(\\.[0-9]+){1,3}").matches(release.name)) { "Bad version name" }
    require(Regex("[0-9a-f]{64}").matches(release.sha256)) { "Bad checksum" }
    require(release.size in 1..MAX_APK_BYTES) { "Bad size" }
    return release.takeIf { it.code > installed }
}
