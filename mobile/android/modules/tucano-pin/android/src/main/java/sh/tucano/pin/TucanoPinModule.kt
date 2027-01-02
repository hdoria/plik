package sh.tucano.pin

import android.content.ClipData
import android.content.ClipboardManager
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.PersistableBundle
import android.os.SystemClock
import android.provider.Settings
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import expo.modules.kotlin.Promise
import com.reactnativecommunity.webview.RNCWebView
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** ClipDescription.EXTRA_IS_SENSITIVE, by its name: phones older than it (Android 13) may read it too. */
private const val SENSITIVE = "android.content.extra.IS_SENSITIVE"

/** What marks a link this app copied (copyLink). */
private const val COPIED_LINK = "sh.tucano.copied-link"

/** When it was copied (Moment). It goes with the link, so an app that was closed knows it too. */
private const val COPIED_AT = "sh.tucano.copied-link.at"
private const val COPIED_BOOT = "sh.tucano.copied-link.boot"

/** How long the phone had been on (ms, asleep too), the `boot`th time it was turned on. The person can't set it, as they can the time of day. */
private data class Moment(val at: Long, val boot: Int) {
    fun toMap() = mapOf("at" to at.toDouble(), "boot" to boot)
}

/** What JS asks of the pins: which places have one, and a WebView that takes them; of a link on the clipboard; and of the network. */
class TucanoPinModule : Module() {
    override fun definition() = ModuleDefinition {
        Name("TucanoPin")

        /**
         * onDownload: a download a WebView handed over (see takeDownloads): its view's tag, address, disposition, type.
         * onNetwork: the network the phone is on, as it changes; null: none. The system is asked only while someone listens.
         */
        Events("onDownload", "onNetwork")
        OnStartObserving("onNetwork") { watchNetwork() }
        OnStopObserving("onNetwork") { leaveNetwork() }
        OnDestroy { leaveNetwork() }

        /** Every place with a pin, "host:port" → fingerprint (base64url sha256 of the certificate). Replaces the ones before. */
        Function("setPins") { pins: Map<String, String> ->
            Pin.set(pins)
        }

        /**
         * A cookie for an address, in the CookieManager the WebView (and RN's networking) read: the
         * server page's sign-in, `tucano=<key>; …; HttpOnly`, as the Kotlin's signInAndLoad set it.
         * Resolves once it's kept (flushed).
         */
        AsyncFunction("setCookie") { url: String, cookie: String, promise: Promise ->
            val cookies = CookieManager.getInstance()
            cookies.setAcceptCookie(true)
            cookies.setCookie(url, cookie) { ok ->
                cookies.flush()
                promise.resolve(ok)
            }
        }.runOnQueue(Queues.MAIN)

        /**
         * A react-native-webview (its native tag) told to take a pinned certificate: its client is
         * swapped for one that goes on when the certificate shown is the pinned one for that place.
         * Resolves whether there was a WebView there. (On the main thread, where views are.)
         */
        AsyncFunction("pinWebView") { tag: Int ->
            val view = appContext.findView<View>(tag) ?: return@AsyncFunction false
            val web = find(view) ?: return@AsyncFunction false
            if (web.webViewClient !is PinnedWebViewClient) web.webViewClient = PinnedWebViewClient()
            true
        }.runOnQueue(Queues.MAIN)

        /**
         * A react-native-webview (its native tag) whose downloads come to JS instead of the phone's
         * Downloads folder (the library's own listener): as the Kotlin's, the app fetches the file
         * signed in and offers it to share or save. Resolves whether there was a WebView there.
         */
        AsyncFunction("takeDownloads") { tag: Int ->
            val view = appContext.findView<View>(tag) ?: return@AsyncFunction false
            val web = find(view) ?: return@AsyncFunction false
            web.setDownloadListener { url, _, disposition, mime, _ ->
                sendEvent("onDownload", mapOf("tag" to tag, "url" to url, "disposition" to disposition, "mime" to mime))
            }
            true
        }.runOnQueue(Queues.MAIN)

        /**
         * What an expression is worth, as JSON, in the page a react-native-webview (its native tag) has now: a file that the
         * page made by itself comes this way. It is the app that asks, each time: the page still gets no interface of it to
         * call. null: no WebView there.
         */
        AsyncFunction("askPage") { tag: Int, expression: String, promise: Promise ->
            val web = appContext.findView<View>(tag)?.let { find(it) }
            if (web == null) {
                promise.resolve(null)
            } else {
                web.evaluateJavascript(expression) { json: String? -> promise.resolve(json) }
            }
        }.runOnQueue(Queues.MAIN)

        /** A link that lets someone in, on the clipboard: the system's preview hides it, and `copiedLink` knows it again. */
        Function("copyLink") { link: String ->
            val clip = ClipData.newPlainText(null, link)
            val now = now()
            clip.description.extras = PersistableBundle().apply {
                putBoolean(SENSITIVE, true)
                putBoolean(COPIED_LINK, true)
                putLong(COPIED_AT, now.at)
                putInt(COPIED_BOOT, now.boot)
            }
            clipboard.setPrimaryClip(clip)
        }

        /**
         * When the link on the clipboard was copied, and now. null when it's anything else, or this app isn't in
         * use (Android 10+). Only the description is read: the system tells no one of a paste, and no text comes.
         */
        Function("copiedLink") { copiedLink()?.let { mapOf("since" to it.toMap(), "now" to now().toMap()) } }

        /** Empties the clipboard, if it still has the link copied then. */
        Function("clearCopiedLink") { at: Double, boot: Int ->
            if (copiedLink() == Moment(at.toLong(), boot)) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) clipboard.clearPrimaryClip()
                else clipboard.setPrimaryClip(ClipData.newPlainText(null, ""))
            }
        }
    }

    private var watching: ConnectivityManager.NetworkCallback? = null

    private val connectivity: ConnectivityManager
        get() = requireNotNull(appContext.reactContext).getSystemService(ConnectivityManager::class.java)

    /** Each connection has a number of its own, so Wi-Fi off and on again is another network. */
    private fun watchNetwork() {
        if (watching != null) return
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = sendEvent("onNetwork", mapOf("network" to network.networkHandle.toString()))
            override fun onLost(network: Network) = sendEvent("onNetwork", mapOf("network" to null))
        }
        // A system that refuses leaves the app as it is without this: it waits for the next try.
        if (runCatching { connectivity.registerDefaultNetworkCallback(callback) }.isSuccess) watching = callback
    }

    private fun leaveNetwork() {
        watching?.let { runCatching { connectivity.unregisterNetworkCallback(it) } }
        watching = null
    }

    private val clipboard: ClipboardManager
        get() = requireNotNull(appContext.reactContext).getSystemService(ClipboardManager::class.java)

    /** A phone that doesn't count its restarts is always on its first. */
    private fun now() = Moment(
        SystemClock.elapsedRealtime(),
        Settings.Global.getInt(requireNotNull(appContext.reactContext).contentResolver, Settings.Global.BOOT_COUNT, 0),
    )

    /** One copied by a version of the app that kept no moment has none of this phone's: -1. */
    private fun copiedLink(): Moment? =
        clipboard.primaryClipDescription?.extras?.takeIf { it.getBoolean(COPIED_LINK) }?.let { Moment(it.getLong(COPIED_AT, -1), it.getInt(COPIED_BOOT, -1)) }

    private fun find(view: View): RNCWebView? {
        if (view is RNCWebView) return view
        if (view is ViewGroup) for (i in 0 until view.childCount) find(view.getChildAt(i))?.let { return it }
        return null
    }
}
