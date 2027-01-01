package io.github.miausalvaje.vinylsync

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

private const val RELEASES = "https://github.com/miausalvaje/VinylSync/releases"
private const val CHECK_EVERY_MS = 6 * 60 * 60 * 1000L
private const val RETRY_AFTER_MS = 15 * 60 * 1000L

internal sealed interface UpdateState {
    data object Idle : UpdateState
    data class Available(val release: Release) : UpdateState
    data class Working(val text: String) : UpdateState
    data class Confirm(val intent: Intent) : UpdateState
    data class Message(val text: String) : UpdateState
}

/** Updates the app from the GitHub releases of the project. */
internal object Updater {
    private val main = Handler(Looper.getMainLooper())
    private val network = Executors.newSingleThreadExecutor { Thread(it, "updater").apply { isDaemon = true } }
    private val busy = AtomicBoolean(false)
    private var nextCheckAt = 0L

    /** Only touched on the main thread. */
    var state: UpdateState = UpdateState.Idle
        private set
    var listener: ((UpdateState) -> Unit)? = null

    fun show(next: UpdateState) {
        main.post { state = next; listener?.invoke(next) }
    }

    /** Called from the main thread. With [asked] false it stays silent unless there is a new version. */
    fun check(context: Context, asked: Boolean) {
        val app = context.applicationContext
        if (!asked && SystemClock.elapsedRealtime() < nextCheckAt) return
        if (!busy.compareAndSet(false, true)) return
        if (asked) show(UpdateState.Working(app.getString(R.string.update_checking)))
        network.execute {
            var wait = CHECK_EVERY_MS
            try {
                val installed = installed(app)
                val release = fetchRelease(app, installed.longVersionCode)
                if (release != null) show(UpdateState.Available(release))
                else if (asked) show(UpdateState.Message(app.getString(R.string.update_none, installed.versionName)))
            } catch (_: Exception) {
                wait = RETRY_AFTER_MS
                if (asked) show(UpdateState.Message(app.getString(R.string.update_offline)))
            } finally {
                main.post { nextCheckAt = SystemClock.elapsedRealtime() + wait }
                busy.set(false)
            }
        }
    }

    fun install(context: Context, release: Release) {
        val app = context.applicationContext
        if (!busy.compareAndSet(false, true)) return
        show(UpdateState.Working(app.getString(R.string.update_downloading)))
        network.execute {
            val file = File(app.cacheDir, "update.apk")
            try {
                open("$RELEASES/download/android-v${release.name}/VinylSync.apk").use { copyVerified(it, file, release) }
                if (!isGenuine(app, file, release)) throw SecurityException("Not this app")
                show(UpdateState.Working(app.getString(R.string.update_installing)))
                commit(app, file)
            } catch (_: SecurityException) {
                show(UpdateState.Message(app.getString(R.string.update_invalid)))
            } catch (_: Exception) {
                show(UpdateState.Message(app.getString(R.string.update_download_failed)))
            } finally {
                file.delete()
                busy.set(false)
            }
        }
    }

    fun installed(context: Context): PackageInfo = context.packageManager.getPackageInfo(context.packageName, 0)

    private fun fetchRelease(app: Context, installed: Long): Release? {
        // No release published yet: nothing newer.
        val text = try {
            open("$RELEASES/latest/download/version.json").use { String(it.readNBytesCompat(20_000)) }
        } catch (_: MissingRelease) {
            return null
        }
        return parseRelease(text, app.packageName, installed)
    }

    private class MissingRelease : IOException()

    private fun open(address: String): InputStream {
        val connection = URL(address).openConnection() as HttpURLConnection
        connection.connectTimeout = 10_000
        connection.readTimeout = 30_000
        // GitHub redirects to its storage. Java only follows redirects that stay on HTTPS.
        when (val code = connection.responseCode) {
            200 -> return connection.inputStream
            404 -> { connection.disconnect(); throw MissingRelease() }
            else -> { connection.disconnect(); throw IOException("HTTP $code") }
        }
    }

    /** Android checks the signature as well; failing here avoids a confusing system message. */
    private fun isGenuine(app: Context, file: File, release: Release): Boolean {
        val flags = PackageManager.GET_SIGNING_CERTIFICATES
        val other = app.packageManager.getPackageArchiveInfo(file.path, flags) ?: return false
        fun signers(info: PackageInfo) = info.signingInfo?.apkContentsSigners?.toSet().orEmpty()
        val mine = signers(app.packageManager.getPackageInfo(app.packageName, flags))
        return other.packageName == app.packageName && other.longVersionCode == release.code &&
            mine.isNotEmpty() && signers(other) == mine
    }

    private fun commit(app: Context, file: File) {
        val installer = app.packageManager.packageInstaller
        installer.mySessions.forEach { runCatching { installer.abandonSession(it.sessionId) } }
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(app.packageName)
        params.setSize(file.length())
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val id = installer.createSession(params)
        try {
            installer.openSession(id).use { session ->
                session.openWrite("app", 0, file.length()).use { out ->
                    file.inputStream().use { it.copyTo(out) }
                    session.fsync(out)
                }
                val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
                val answer = Intent(app, InstallReceiver::class.java)
                session.commit(PendingIntent.getBroadcast(app, id, answer, PendingIntent.FLAG_UPDATE_CURRENT or mutable).intentSender)
            }
        } catch (error: Exception) {
            runCatching { installer.abandonSession(id) }
            throw error
        }
    }

    fun answered(context: Context, intent: Intent) {
        when (val code = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_SUCCESS -> show(UpdateState.Idle)
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION") val confirmation = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
                // Opened by the activity: from the background Android would not show it.
                show(UpdateState.Confirm(confirmation))
            }
            // Also the answer of an older session that was replaced by a new one.
            PackageInstaller.STATUS_FAILURE_ABORTED -> if (!busy.get()) show(UpdateState.Message(context.getString(R.string.update_cancelled)))
            PackageInstaller.STATUS_FAILURE_BLOCKED -> show(UpdateState.Message(context.getString(R.string.update_blocked)))
            PackageInstaller.STATUS_FAILURE_STORAGE -> show(UpdateState.Message(context.getString(R.string.update_storage)))
            else -> show(UpdateState.Message(context.getString(R.string.update_failed, code)))
        }
    }
}

class InstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = Updater.answered(context, intent)
}

/** Copies exactly the announced bytes, or throws. */
internal fun copyVerified(input: InputStream, file: File, release: Release) {
    val digest = MessageDigest.getInstance("SHA-256")
    var total = 0L
    file.outputStream().use { out ->
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            total += read
            if (total > release.size) throw SecurityException("Too long")
            digest.update(buffer, 0, read)
            out.write(buffer, 0, read)
        }
    }
    // Shorter is a dropped connection, not a forged file.
    if (total < release.size) throw IOException("Incomplete download")
    if (digest.digest().joinToString("") { "%02x".format(it) } != release.sha256) throw SecurityException("Bad checksum")
}

/** InputStream.readNBytes needs Android 13. */
internal fun InputStream.readNBytesCompat(limit: Int): ByteArray {
    val out = java.io.ByteArrayOutputStream()
    val buffer = ByteArray(4096)
    while (true) {
        val read = read(buffer)
        if (read < 0) return out.toByteArray()
        out.write(buffer, 0, read)
        if (out.size() > limit) throw IOException("Too long")
    }
}
