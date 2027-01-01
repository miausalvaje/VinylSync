package io.github.miausalvaje.vinylsync

import java.net.URI

/** Origin of a server typed by hand, or null. HTTPS only: without it Android gives no microphone to the page. */
internal fun normalizeServer(text: String): String? {
    val typed = text.trim()
    if (typed.isEmpty()) return null
    return originOf(if ("://" in typed) typed else "https://$typed")
}

internal fun originOf(url: String): String? {
    val uri = runCatching { URI(url) }.getOrNull() ?: return null
    val host = uri.host ?: return null
    if (!uri.scheme.equals("https", ignoreCase = true) || uri.userInfo != null) return null
    val port = if (uri.port == -1 || uri.port == 443) "" else ":${uri.port}"
    return "https://${host.lowercase()}$port"
}
