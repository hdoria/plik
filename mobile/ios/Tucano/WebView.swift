import SwiftUI
import TucanoCore
import UIKit
import WebKit

/// The server's own page, which brings its own bridge to its core over HTTP. This app gives it
/// nothing of its own (no script message handlers): a server, even one taken over, reaches nothing
/// on the phone through it. Each server keeps its own cookies and storage, apart from the others'.
/// The system ends the page to free memory, and it comes back by itself, where it was.
struct ServerWebView: View {
    let server: Server
    var start: URL? = nil // a page of the server's (a preview) instead of its root
    var onOpenWindow: (URL) -> Void = { _ in }
    /// The address of what is on it now. A file it downloads in place of a first page counts, once that ended. Nil: the
    /// system ended the page.
    var onShown: (URL?) -> Void = { _ in }
    var onDownloaded: (URL) -> Void = { _ in }
    @Environment(Servers.self) private var servers
    @State private var stopped: URL? // where it was when none was to come by itself any more
    @State private var asked: URL? // where the person asked for it again

    static func store(for server: Server) -> WKWebsiteDataStore { WKWebsiteDataStore(forIdentifier: server.id) }

    /// Forgetting a server: its cookies, its storage, its cache.
    @MainActor static func forget(_ server: Server) async {
        try? await WKWebsiteDataStore.remove(forIdentifier: server.id)
    }

    var body: some View {
        if let stopped {
            ContentUnavailableView {
                Label("Esta página fechou e não voltou sozinha.", systemImage: "arrow.clockwise")
            } actions: {
                Button("Tentar de novo") {
                    // Whoever signed out doesn't see it again.
                    if servers.token(for: server) != nil { (asked, self.stopped) = (stopped, nil) }
                }
                .buttonStyle(.borderedProminent).tint(Theme.tintFill)
            }
            .onAppear { UIAccessibility.post(notification: .announcement, argument: String(localized: "Esta página fechou e não voltou sozinha.")) }
        } else if let token = servers.token(for: server) {
            Page(server: server, token: token, start: asked ?? start ?? server.origin.appendingPathComponent(""), swipes: start != nil, again: asked != nil,
                 key: { servers.token(for: server) }, onOpenWindow: onOpenWindow, onShown: onShown, onDownloaded: onDownloaded, onStopped: { stopped = $0 })
        }
    }
}

/// The page itself, in WebKit.
private struct Page: UIViewRepresentable {
    let server: Server
    let token: String
    let start: URL
    let swipes: Bool
    let again: Bool // the person asked for one that didn't come back by itself
    /// The server's key now. Nil: the person signed out.
    let key: () -> String?
    let onOpenWindow: (URL) -> Void
    let onShown: (URL?) -> Void
    let onDownloaded: (URL) -> Void
    /// It ended as many times as it can, it couldn't be reached again, or the person signed out: where it was.
    let onStopped: (URL) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = ServerWebView.store(for: server)
        config.allowsInlineMediaPlayback = true
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        // A page opened from a message (an artifact, a preview): swiping goes back through its links.
        // The full Tucano is one page of its own, where a swipe would only leave it.
        web.allowsBackForwardNavigationGestures = swipes
        web.isInspectable = true // Safari's Web Inspector, from the Mac: for us, while it's being built
        let refresh = UIRefreshControl()
        refresh.addTarget(context.coordinator, action: #selector(Coordinator.reload(_:)), for: .valueChanged)
        web.scrollView.refreshControl = refresh
        context.coordinator.web = web
        context.coordinator.signInAndLoad(web, token)
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        context.coordinator.parent = self
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
        var parent: Page
        weak var web: WKWebView?
        private var downloads: [ObjectIdentifier: URL] = [:]
        private var hasPage = false
        private var page: ReturningPage
        private var returning: Bool // another was there before, and this one hasn't shown yet
        private var refused = false // what answered isn't the computer at home

        init(_ parent: Page) {
            self.parent = parent
            returning = parent.again
            page = ReturningPage(address: parent.start, server: parent.server.origin, away: UIApplication.shared.applicationState == .background)
            super.init()
            NotificationCenter.default.addObserver(self, selector: #selector(left), name: UIApplication.didEnterBackgroundNotification, object: nil)
            NotificationCenter.default.addObserver(self, selector: #selector(cameBack), name: UIApplication.willEnterForegroundNotification, object: nil)
        }

        /// Signed in the way the server's own link would: its cookie, so the token is in no address.
        func signInAndLoad(_ web: WKWebView, _ token: String) {
            let origin = parent.server.origin
            var props: [HTTPCookiePropertyKey: Any] = [
                .name: "tucano", .value: token, .domain: origin.host ?? "", .path: "/",
                .expires: Date().addingTimeInterval(365 * 86400), HTTPCookiePropertyKey("HttpOnly"): "TRUE",
            ]
            if origin.scheme == "https" { props[.secure] = "TRUE" }
            guard let cookie = HTTPCookie(properties: props) else { return load(web) }
            web.configuration.websiteDataStore.httpCookieStore.setCookie(cookie) { self.load(web) }
        }

        /// One that was there loads again in its place, so the way back through its links stays as it was.
        private func load(_ web: WKWebView) {
            refused = false
            if hasPage { web.reload() } else { web.load(URLRequest(url: parent.start)) }
        }

        // MARK: when the system ends it

        /// WebKit alone brings the first one back, and leaves the next, if it ends soon after, blank for good. With this
        /// here it does neither. Where it was is in its list: `url` can be of a page it was only going to.
        func webViewWebContentProcessDidTerminate(_ web: WKWebView) {
            guard page.ended(on: web.backForwardList.currentItem?.url, at: .now) else { return }
            parent.onShown(nil)
            comeBack()
        }

        @objc private func left() { page.away = true }
        @objc private func cameBack() { page.away = false; comeBack() }

        private func comeBack() {
            guard let web, let address = page.address else { return }
            if page.stopped { return parent.onStopped(address) }
            guard page.returns() else { return }
            // The person may have signed out since it opened.
            guard let token = parent.key() else { return parent.onStopped(address) }
            returning = true
            signInAndLoad(web, token)
        }

        /// Back in the app with no connection, or away from the computer at home: WebKit leaves it blank.
        func webView(_ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            let error = error as NSError
            // Cancelled: another load took its place, unless its certificate was refused. 102: it came as a file (WebKit's
            // "interrupted by a policy change").
            let went = (error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled && !refused) || (error.domain == "WebKitErrorDomain" && error.code == 102)
            if returning, !went, let address = page.address { parent.onStopped(address) }
        }

        // Pulling down starts the page again: its own reconnect, by hand.
        @objc func reload(_ sender: UIRefreshControl) {
            web?.reload()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { sender.endRefreshing() }
        }

        // A computer at home: its own certificate, the one whose fingerprint came in the QR code (Pin).
        func webView(_ web: WKWebView, respondTo challenge: URLAuthenticationChallenge) async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
            let answer = Pin.answer(challenge, pin: parent.server.pin)
            if answer.0 == .cancelAuthenticationChallenge { refused = true }
            return answer
        }

        // MARK: where it may go

        func webView(_ web: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let url = action.request.url else { return .cancel }
            // Frames inside the page (an agent's page in the panel) follow the page's own policy.
            if let frame = action.targetFrame, !frame.isMainFrame { return .allow }
            if action.shouldPerformDownload { return .download }
            switch Navigation.decide(url, server: parent.server.origin) {
            case .stay: return .allow
            case .outside:
                await UIApplication.shared.open(url)
                return .cancel
            case .refuse: return .cancel
            }
        }

        func webView(_ web: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
            let attachment = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")?.lowercased().hasPrefix("attachment") ?? false
            return attachment || !response.canShowMIMEType ? .download : .allow
        }

        /// The page it went to. A download never gets here.
        func webView(_ web: WKWebView, didCommit navigation: WKNavigation!) {
            (hasPage, returning) = (true, false)
            page.shows(at: .now)
            if let url = web.url { parent.onShown(url) }
        }

        // window.open: the server's previews in a sheet of their own (same sign-in); the web, outside.
        func webView(_ web: WKWebView, createWebViewWith config: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            guard let url = action.request.url else { return nil }
            switch Navigation.decide(url, server: parent.server.origin) {
            case .stay: parent.onOpenWindow(url)
            case .outside: UIApplication.shared.open(url)
            case .refuse: break
            }
            return nil
        }

        // The microphone, for dictation: audio only, and only for this server's own page.
        func webView(_ web: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin, initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision {
            let mine = origin.host == parent.server.origin.host && origin.protocol == parent.server.origin.scheme
            return mine && type == .microphone ? .prompt : .deny
        }

        // MARK: downloads: a file an agent made, saved here and offered to share or save

        func webView(_ web: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { began(download) }
        func webView(_ web: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { began(download) }

        private func began(_ download: WKDownload) {
            download.delegate = self
            if !hasPage { page.downloads() }
        }

        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
            let dir = ExportFile.folder.appendingPathComponent(UUID().uuidString, isDirectory: true)
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let file = dir.appendingPathComponent(suggestedFilename)
            downloads[ObjectIdentifier(download)] = file
            return file
        }

        func downloadDidFinish(_ download: WKDownload) {
            if let file = downloads.removeValue(forKey: ObjectIdentifier(download)) { parent.onDownloaded(file) }
            ended(download)
        }

        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
            downloads.removeValue(forKey: ObjectIdentifier(download))
            ended(download)
        }

        private func ended(_ download: WKDownload) {
            if !hasPage, let url = download.originalRequest?.url { parent.onShown(url) }
        }
    }
}
