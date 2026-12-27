package sh.tucano.pin

import android.content.ClipData
import android.content.ClipboardManager
import android.os.Build
import android.os.PersistableBundle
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

/** What JS asks of the pins: which places have one, and a WebView that takes them; and of a link on the clipboard. */
class TucanoPinModule : Module() {
    override fun definition() = ModuleDefinition {
        Name("TucanoPin")

        /** A download a WebView handed over (see takeDownloads): its view's tag, address, disposition, type. */
        Events("onDownload")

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

        /** A link that lets someone in, on the clipboard: the system's preview hides it, and `copiedLinkSince` knows it again. */
        Function("copyLink") { link: String ->
            val clip = ClipData.newPlainText(null, link)
            clip.description.extras = PersistableBundle().apply {
                putBoolean(SENSITIVE, true)
                putBoolean(COPIED_LINK, true)
            }
            clipboard.setPrimaryClip(clip)
        }

        /**
         * When the link on the clipboard was copied (ms since 1970). null when it's anything else, or this app isn't in
         * use (Android 10+). Only the description is read: the system tells no one of a paste, and no text comes.
         */
        Function("copiedLinkSince") { copiedLinkSince()?.toDouble() }

        /** Empties the clipboard, if it still has the link copied then. */
        Function("clearCopiedLink") { since: Double ->
            if (copiedLinkSince() == since.toLong()) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) clipboard.clearPrimaryClip()
                else clipboard.setPrimaryClip(ClipData.newPlainText(null, ""))
            }
        }
    }

    private val clipboard: ClipboardManager
        get() = requireNotNull(appContext.reactContext).getSystemService(ClipboardManager::class.java)

    private fun copiedLinkSince(): Long? =
        clipboard.primaryClipDescription?.takeIf { it.extras?.getBoolean(COPIED_LINK) == true }?.timestamp

    private fun find(view: View): RNCWebView? {
        if (view is RNCWebView) return view
        if (view is ViewGroup) for (i in 0 until view.childCount) find(view.getChildAt(i))?.let { return it }
        return null
    }
}
