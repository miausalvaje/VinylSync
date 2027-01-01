package io.github.miausalvaje.vinylsync

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

private const val MICROPHONE_REQUEST = 1
private const val INSTALL_PERMISSION_REQUEST = 2

/** Shows the web interface of a VinylSync server, with microphone, full screen and updates. */
class MainActivity : Activity() {
    private lateinit var root: FrameLayout
    private lateinit var web: WebView
    private lateinit var offline: LinearLayout
    private lateinit var offlineText: TextView
    private var fullscreen: View? = null
    private var fullscreenCallback: WebChromeClient.CustomViewCallback? = null
    private var microphoneRequest: PermissionRequest? = null
    private var dialog: AlertDialog? = null
    private var pendingInstall: Release? = null
    private var failed = false

    private val prefs by lazy { getSharedPreferences("app", MODE_PRIVATE) }
    private var server: String?
        get() = prefs.getString("server", null)
        set(value) = prefs.edit().putString("server", value).apply()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Lyrics are read from a distance, and Android silences the microphone once the screen is off.
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        root = FrameLayout(this)
        root.setOnApplyWindowInsetsListener { view, insets -> applyInsets(view, insets) }
        setContentView(root)
        createWebView()
        createOfflineView()
        if (server == null) {
            val data = packageManager.getApplicationInfo(packageName, PackageManager.GET_META_DATA).metaData
            server = normalizeServer(data?.getString("vinylsync.server").orEmpty())
        }
        if (server == null) askServer() else load()
    }

    private fun applyInsets(view: View, insets: WindowInsets): WindowInsets {
        if (Build.VERSION.SDK_INT >= 30) {
            val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            return WindowInsets.CONSUMED
        }
        @Suppress("DEPRECATION")
        view.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
        @Suppress("DEPRECATION")
        return insets.consumeSystemWindowInsets()
    }

    // The page is the server chosen by the user; every other address opens in the browser.
    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView() {
        web = WebView(this)
        web.setBackgroundColor(getColor(R.color.background))
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            // A dropped capture has to resume without a tap.
            mediaPlaybackRequiresUserGesture = false
        }
        web.addJavascriptInterface(Bridge(), "VinylSyncApp")
        web.webViewClient = Client()
        web.webChromeClient = Chrome()
        root.addView(web, 0, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    }

    private fun createOfflineView() {
        val space = (24 * resources.displayMetrics.density).toInt()
        offlineText = TextView(this).apply { textSize = 18f; gravity = Gravity.CENTER; setPadding(0, 0, 0, space) }
        offline = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(space, space, space, space)
            setBackgroundColor(getColor(R.color.background))
            addView(offlineText, MATCH_PARENT, WRAP_CONTENT)
            addView(Button(context).apply { setText(R.string.retry); setOnClickListener { load() } }, WRAP_CONTENT, WRAP_CONTENT)
            addView(Button(context).apply { setText(R.string.change_server); setOnClickListener { askServer() } }, WRAP_CONTENT, WRAP_CONTENT)
            visibility = View.GONE
        }
        root.addView(offline, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    }

    private fun load() {
        failed = false
        web.loadUrl("${server ?: return}/")
    }

    override fun onStart() {
        super.onStart()
        Updater.listener = ::showUpdate
        resumeUpdates()
    }

    override fun onStop() {
        Updater.listener = null
        super.onStop()
    }

    override fun onDestroy() {
        dialog?.dismiss()
        web.destroy()
        super.onDestroy()
    }

    // --- Server ---

    private fun askServer() {
        val space = (24 * resources.displayMetrics.density).toInt()
        val field = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setHint(R.string.server_hint)
            setText(server.orEmpty())
            isSingleLine = true
        }
        val box = FrameLayout(this).apply { setPadding(space, 0, space, 0); addView(field) }
        val builder = AlertDialog.Builder(this).setTitle(R.string.server_title).setMessage(R.string.server_help)
            .setView(box).setPositiveButton(R.string.connect, null).setCancelable(server != null)
        if (server != null) builder.setNegativeButton(R.string.cancel, null)
        val asking = show(builder)
        // Set here so that a wrong address does not close the dialog.
        val connect = asking.getButton(AlertDialog.BUTTON_POSITIVE)
        connect.setOnClickListener {
            val address = normalizeServer(field.text.toString())
            if (address == null) { field.error = getString(R.string.server_invalid); return@setOnClickListener }
            connect.isEnabled = false
            connect.setText(R.string.server_checking)
            thread(isDaemon = true) {
                val found = isVinylSync(address)
                runOnUiThread {
                    if (!asking.isShowing) return@runOnUiThread
                    connect.isEnabled = true
                    connect.setText(R.string.connect)
                    if (found) { server = address; asking.dismiss(); load(); resumeUpdates() }
                    else field.error = getString(R.string.server_unreachable)
                }
            }
        }
    }

    private fun isVinylSync(address: String): Boolean = runCatching {
        val connection = URL("$address/api/health").openConnection() as HttpURLConnection
        connection.connectTimeout = 8_000
        connection.readTimeout = 8_000
        connection.instanceFollowRedirects = false
        connection.responseCode == 200 &&
            "auth_required" in connection.inputStream.use { String(it.readNBytesCompat(10_000)) }
    }.getOrDefault(false)

    private fun show(builder: AlertDialog.Builder): AlertDialog {
        dialog?.dismiss()
        return builder.show().also { dialog = it }
    }

    // --- Updates ---

    /** Shows what happened while the activity was away, or looks for a new version. */
    private fun resumeUpdates() {
        if (Updater.state != UpdateState.Idle) showUpdate(Updater.state) else Updater.check(this, asked = false)
    }

    private fun showUpdate(state: UpdateState) {
        if (isFinishing || isDestroyed) return
        // Without a server the address comes first; the update is offered afterwards.
        if (server == null) return
        when (state) {
            UpdateState.Idle -> Unit
            is UpdateState.Available -> offerUpdate(state.release)
            is UpdateState.Working -> show(AlertDialog.Builder(this).setMessage(state.text).setCancelable(false))
            is UpdateState.Message -> {
                Updater.show(UpdateState.Idle)
                show(AlertDialog.Builder(this).setMessage(state.text).setPositiveButton(R.string.ok, null))
            }
            is UpdateState.Confirm -> {
                // Stays behind the system window, in case it is closed without answering.
                show(
                    AlertDialog.Builder(this).setMessage(R.string.update_confirm)
                        .setPositiveButton(R.string.open_confirmation) { _, _ -> showUpdate(state) }
                        .setNegativeButton(R.string.cancel) { _, _ -> Updater.show(UpdateState.Idle) }
                        .setCancelable(false),
                )
                runCatching { startActivity(state.intent) }
            }
        }
    }

    private fun offerUpdate(release: Release) {
        val text = listOf(release.notes, getString(R.string.update_body)).filter { it.isNotBlank() }.joinToString("\n\n")
        show(
            AlertDialog.Builder(this).setTitle(getString(R.string.update_title, release.name)).setMessage(text)
                .setPositiveButton(R.string.update_install) { _, _ -> install(release) }
                .setNegativeButton(R.string.later) { _, _ -> Updater.show(UpdateState.Idle) }
                .setOnCancelListener { Updater.show(UpdateState.Idle) },
        )
    }

    private fun install(release: Release) {
        if (packageManager.canRequestPackageInstalls()) { Updater.install(this, release); return }
        show(
            AlertDialog.Builder(this).setMessage(R.string.update_permission)
                .setPositiveButton(R.string.give_permission) { _, _ ->
                    pendingInstall = release
                    Updater.show(UpdateState.Idle)
                    val screen = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName"))
                    @Suppress("DEPRECATION")
                    runCatching { startActivityForResult(screen, INSTALL_PERMISSION_REQUEST) }
                }
                .setNegativeButton(R.string.later) { _, _ -> Updater.show(UpdateState.Idle) }
                .setCancelable(false),
        )
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != INSTALL_PERMISSION_REQUEST) return
        val release = pendingInstall ?: return
        pendingInstall = null
        if (packageManager.canRequestPackageInstalls()) Updater.install(this, release)
    }

    // --- Microphone ---

    private fun askMicrophone(request: PermissionRequest) {
        val wanted = request.resources.contentEquals(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        if (!wanted || originOf(request.origin.toString()) != server) { request.deny(); return }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            request.grant(request.resources)
            return
        }
        microphoneRequest?.deny()
        microphoneRequest = request
        requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), MICROPHONE_REQUEST)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != MICROPHONE_REQUEST) return
        val request = microphoneRequest ?: return
        microphoneRequest = null
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) request.grant(request.resources) else request.deny()
    }

    // --- Full screen and back ---

    private fun showBars(visible: Boolean) {
        if (Build.VERSION.SDK_INT >= 30) {
            val controller = window.insetsController ?: return
            controller.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            if (visible) controller.show(WindowInsets.Type.systemBars()) else controller.hide(WindowInsets.Type.systemBars())
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = if (visible) View.SYSTEM_UI_FLAG_VISIBLE else
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
        }
    }

    private fun leaveFullscreen() {
        val view = fullscreen ?: return
        fullscreen = null
        root.removeView(view)
        web.visibility = View.VISIBLE
        showBars(true)
        fullscreenCallback?.onCustomViewHidden()
        fullscreenCallback = null
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (fullscreen != null) { leaveFullscreen(); return }
        // First closes what is open in the page. Leaving keeps the page, so coming back is immediate.
        web.evaluateJavascript("Boolean(window.vinylSyncBack && window.vinylSyncBack())") { if (it != "true") moveTaskToBack(true) }
    }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val address = request.url.toString()
            if (originOf(address) == server) return false
            if (request.url.scheme == "https") runCatching { startActivity(Intent(Intent.ACTION_VIEW, request.url)) }
            return true
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame) return
            failed = true
            offlineText.text = getString(R.string.offline, server.orEmpty().removePrefix("https://"))
            offline.visibility = View.VISIBLE
        }

        override fun onPageFinished(view: WebView, url: String) {
            if (!failed) offline.visibility = View.GONE
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            leaveFullscreen()
            root.removeView(web)
            web.destroy()
            createWebView()
            load()
            return true
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onPermissionRequest(request: PermissionRequest) = runOnUiThread { askMicrophone(request) }

        override fun onShowCustomView(view: View, callback: CustomViewCallback) {
            if (fullscreen != null) { callback.onCustomViewHidden(); return }
            fullscreen = view
            fullscreenCallback = callback
            web.visibility = View.INVISIBLE
            root.addView(view, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
            showBars(false)
        }

        override fun onHideCustomView() = leaveFullscreen()
    }

    /** Used by the settings panel of the page. Called on a WebView thread. */
    private inner class Bridge {
        @JavascriptInterface
        fun version(): String = Updater.installed(this@MainActivity).versionName.orEmpty()

        @JavascriptInterface
        fun checkForUpdates() = runOnUiThread { Updater.check(this@MainActivity, asked = true) }

        @JavascriptInterface
        fun changeServer() = runOnUiThread { askServer() }
    }
}
