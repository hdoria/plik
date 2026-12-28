import CryptoKit
import SwiftUI
import TucanoCore
import UIKit
import WebKit

/// The drawn characters (open-bot-avatar, MIT), the same the desktop draws. The library is
/// JavaScript, so it runs in WebKit: a still one is drawn once, off screen, into a picture kept
/// on disk; a live one (blinking, thinking, happy) is a small transparent page of its own. The system
/// can end either page to free memory: what each drawing does then is in AvatarPages.swift.
@MainActor @Observable
final class AvatarArt: NSObject, WKNavigationDelegate {
    static let shared = AvatarArt()

    /// The library, bundled (Resources/avatar.js): `window.OBA = { renderAvatarSvg, mountAvatar }`.
    static let script: String = Bundle.main.url(forResource: "avatar", withExtension: "js").flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""

    private struct Drawing: Hashable { let key: String; let source: String; let color: String }

    private(set) var images: [String: UIImage] = [:]
    @ObservationIgnored private var desk = DrawingDesk<Drawing>()
    /// The off-screen page. Nil: the system ended it, or no drawing has asked for one.
    @ObservationIgnored private var page: (number: Int, web: WKWebView)?
    @ObservationIgnored private let folder: URL = {
        let f = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("avatars", isDirectory: true)
        try? FileManager.default.createDirectory(at: f, withIntermediateDirectories: true)
        return f
    }()

    static let side = 240 // px: sharp up to the biggest still one

    override init() {
        super.init()
        NotificationCenter.default.addObserver(self, selector: #selector(left), name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(cameBack), name: UIApplication.willEnterForegroundNotification, object: nil)
    }

    /// The app is in the background.
    var away: Bool { desk.away }
    @objc private func left() { desk.away = true }
    @objc private func cameBack() { desk.away = false; go() }

    /// The picture, if drawn; otherwise it gets drawn and the views that asked redraw.
    func image(_ definition: JSON, color: String) -> UIImage? {
        guard let source = Self.source(definition) else { return nil }
        let key = Self.key(source, color)
        if let done = images[key] { return done }
        let drawing = Drawing(key: key, source: source, color: color)
        if desk.wants(drawing) { Task { draw(drawing) } }
        return nil
    }

    private func file(_ drawing: Drawing) -> URL { folder.appendingPathComponent("\(drawing.key).png") }

    private func draw(_ drawing: Drawing) {
        if let data = try? Data(contentsOf: file(drawing)), let img = UIImage(data: data, scale: 3) {
            images[drawing.key] = img
            return
        }
        desk.make(drawing)
        go()
    }

    /// Opens a page if a drawing needs one, and asks the page for what waits.
    private func go() {
        if let number = desk.opens() {
            let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 10, height: 10))
            web.navigationDelegate = self
            page = (number, web)
            web.loadHTMLString("<!doctype html><meta charset=utf-8><script>\(Self.script)</script>", baseURL: nil)
        }
        guard let page else { return }
        for drawing in desk.asks() { Task { await ask(page.web, page.number, for: drawing) } }
    }

    private func ask(_ web: WKWebView, _ number: Int, for drawing: Drawing) async {
        let js = """
        const svg = OBA.renderAvatarSvg(JSON.parse(def), { color, size: side });
        const img = new Image();
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
        await img.decode();
        const c = document.createElement('canvas');
        c.width = side; c.height = side;
        c.getContext('2d').drawImage(img, 0, 0, side, side);
        return c.toDataURL('image/png');
        """
        do {
            let url = try await web.callAsyncJavaScript(js, arguments: ["def": drawing.source, "color": drawing.color, "side": Self.side], contentWorld: .page) as? String
            answered(drawing, url)
        } catch let error as WKError where error.code == .javaScriptExceptionOccurred {
            answered(drawing, nil) // the page is there, and can't make it
        } catch {
            // Any other is of a page that ended: WebKit may say only that the result is of a type it can't bring.
            ended(number)
        }
    }

    private func answered(_ drawing: Drawing, _ url: String?) {
        if let url, let comma = url.firstIndex(of: ","), let data = Data(base64Encoded: String(url[url.index(after: comma)...])),
           let img = UIImage(data: data, scale: 3) {
            try? data.write(to: file(drawing), options: .atomic)
            images[drawing.key] = img
            desk.answered(drawing, made: true)
        } else {
            desk.answered(drawing, made: false)
        }
        go()
    }

    /// Said by the page itself and by each drawing it left, in any order: only the first one counts.
    private func ended(_ number: Int) {
        if page?.number == number { page = nil }
        desk.ended(number)
        go()
    }

    private func ended(_ web: WKWebView) {
        if let page, page.web === web { ended(page.number) }
    }

    func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
        guard let page, page.web === web else { return }
        desk.loaded(page.number)
        go()
    }

    func webView(_ web: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { ended(web) }
    func webView(_ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) { ended(web) }
    func webViewWebContentProcessDidTerminate(_ web: WKWebView) { ended(web) }

    /// The definition as JSON text, the way the library takes it.
    static func source(_ definition: JSON) -> String? {
        // Sorted keys: the same character is always the same text, so the same picture on disk.
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        guard let data = try? encoder.encode(definition) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private static func key(_ source: String, _ color: String) -> String {
        SHA256.hash(data: Data((source + color).utf8)).prefix(12).map { String(format: "%02x", $0) }.joined()
    }

    /// Only #rgb / #rrggbb goes into a page.
    static func safeColor(_ c: String) -> String { c.range(of: #"^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$"#, options: .regularExpression) != nil ? c : "#5d6470" }
}

/// A character's still picture, and nothing until it's drawn.
struct StillAvatar: View {
    let definition: JSON
    let color: String
    @State private var art = AvatarArt.shared

    var body: some View {
        if let img = art.image(definition, color: color) {
            Image(uiImage: img).resizable().scaledToFit()
        } else {
            Color.clear
        }
    }
}

/// A character that's alive: it blinks, its eyes wander, it reads while thinking, it squints
/// happy when touched. `follow`: its eyes follow the finger. One that ends every page it's in stays still.
struct LiveAvatar: View {
    let definition: JSON
    let color: String
    var mood = "idle"
    var follow = false
    @State private var still = false

    var body: some View {
        if still {
            StillAvatar(definition: definition, color: color).accessibilityHidden(true)
        } else {
            LiveWebView(definition: definition, color: color, mood: mood, follow: follow) { still = true }
        }
    }
}

private struct LiveWebView: UIViewRepresentable {
    let definition: JSON
    let color: String
    let mood: String
    let follow: Bool
    /// As many pages as can ended one right after the other.
    let onStill: () -> Void

    func makeUIView(context: Context) -> WKWebView {
        let web = WKWebView(frame: .zero)
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.isScrollEnabled = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.isUserInteractionEnabled = follow
        web.accessibilityElementsHidden = true
        web.navigationDelegate = context.coordinator
        context.coordinator.web = web
        context.coordinator.go()
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        context.coordinator.parent = self
        guard ["idle", "thinking", "happy"].contains(mood) else { return }
        context.coordinator.desk.mood = mood
        context.coordinator.go()
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    private func page(_ mood: String) -> String {
        let def = (AvatarArt.source(definition) ?? "null").replacingOccurrences(of: "</", with: "<\\/")
        return """
        <!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1,user-scalable=no">
        <style>html,body{margin:0;height:100%;background:transparent;overflow:hidden;-webkit-user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent}#a{position:absolute;inset:0}</style>
        <div id=a></div><script>\(AvatarArt.script)</script>
        <script>
        let mood = '\(mood)', joy = 0;
        const av = OBA.mountAvatar(document.getElementById('a'), { definition: \(def), color: '\(AvatarArt.safeColor(color))', mood, followPointer: \(follow), label: '' });
        window.setMood = m => { mood = m; if (!joy) av.update({ mood: m }) };
        document.addEventListener('pointerdown', () => { clearTimeout(joy); av.update({ mood: 'happy' }); joy = setTimeout(() => { joy = 0; av.update({ mood }) }, 1100) });
        </script>
        """
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate {
        var parent: LiveWebView
        var desk: LivePage
        weak var web: WKWebView?
        private var load: WKNavigation?

        init(_ parent: LiveWebView) {
            self.parent = parent
            desk = LivePage(mood: parent.mood, away: AvatarArt.shared.away)
            super.init()
            NotificationCenter.default.addObserver(self, selector: #selector(left), name: UIApplication.didEnterBackgroundNotification, object: nil)
            NotificationCenter.default.addObserver(self, selector: #selector(cameBack), name: UIApplication.willEnterForegroundNotification, object: nil)
        }

        @objc private func left() { desk.away = true }
        @objc private func cameBack() { desk.away = false; go() }

        /// Opens a page if there's none, and tells the page a mood it doesn't have.
        func go() {
            if let mood = desk.opens(at: .now) { load = web?.loadHTMLString(parent.page(mood), baseURL: nil) }
            if let mood = desk.tells() { web?.evaluateJavaScript("window.setMood && setMood('\(mood)')") }
        }

        private func ended() {
            desk.ended(at: .now)
            if desk.still { parent.onStill() } else { go() }
        }

        func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
            desk.ready()
            go()
        }

        /// The load of a page that already ended can still fail, with the next one on its way.
        private func failed(_ navigation: WKNavigation?) {
            if navigation === load { ended() }
        }

        func webView(_ web: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { failed(navigation) }
        func webView(_ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) { failed(navigation) }
        func webViewWebContentProcessDidTerminate(_ web: WKWebView) { ended() }
    }
}

/// An agent's drawn character with nothing around it: still, or alive when `live`.
struct DrawnAgent: View {
    let agent: Agent
    var live = false
    var mood = "idle"
    var follow = false

    var body: some View {
        if let def = agent.avatar {
            if live {
                LiveAvatar(definition: def, color: agent.hexColor, mood: mood, follow: follow)
            } else {
                StillAvatar(definition: def, color: agent.hexColor)
            }
        }
    }
}
