import SwiftUI
import TucanoCore
import UIKit

/// What an agent showed with a reply: pictures inline, the rest as cards that open the file.
struct ArtifactStrip: View {
    let artifacts: [Artifact]
    @Environment(Store.self) private var store
    @State private var viewing: Artifact?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(artifacts) { a in
                if a.kind == "image" {
                    RemoteImage(path: a.path, most: 280) { viewing = a }
                        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                } else {
                    Button { store.page = URL(string: a.path, relativeTo: store.server.origin.appendingPathComponent(""))?.absoluteURL } label: { card(a) }.buttonStyle(.plain)
                }
            }
        }
        .fullScreenCover(item: $viewing) { a in ImageViewer(path: a.path, title: a.title ?? a.name) }
    }

    private func card(_ a: Artifact) -> some View {
        HStack(spacing: 12) {
            IconTile(systemImage: Self.icon(a.kind), size: 40)
            VStack(alignment: .leading, spacing: 2) {
                Text(a.title.flatMap { $0.isEmpty ? nil : $0 } ?? a.name).font(.subheadline.weight(.semibold)).lines(1)
                Text([Self.word(a.kind), a.size.map { Int64($0).saidAsFile }].compactMap { $0 }.joined(separator: " · ")).font(.caption).foregroundStyle(Theme.text3)
            }
            Spacer(minLength: 0)
            Image(systemName: "arrow.up.forward.square").foregroundStyle(Theme.text3)
        }
        .padding(12)
        .frame(maxWidth: 300)
        .background(Theme.panel, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    }

    static func icon(_ kind: String?) -> String {
        ["video": "play.rectangle.fill", "markdown": "doc.richtext", "html": "globe", "pdf": "doc.fill", "csv": "tablecells", "text": "doc.plaintext"][kind ?? ""] ?? "doc"
    }
    static func word(_ kind: String?) -> String? {
        ["video": String(localized: "Vídeo"), "markdown": String(localized: "Documento"), "html": String(localized: "Página"), "pdf": "PDF", "csv": String(localized: "Planilha"), "text": String(localized: "Texto")][kind ?? ""]
    }
}

/// A picture of the server's, fetched signed in. One that the network loses is asked for again (LostPictures.swift); one that
/// doesn't come leaves a place that says so, with a button for whoever doesn't want to wait.
struct RemoteImage: View {
    let path: String
    var most: CGFloat? // how wide and how tall it may be
    var open: (() -> Void)? // a tap on it, once it is there
    @Environment(Store.self) private var store
    @State private var image: (of: String, drawn: UIImage)?
    @State private var missing = false
    @State private var asked = false // the person asked for it again, and it hasn't come since
    @State private var picture: LostPictures<UIImage>.Picture?

    private var key: String { "\(store.server.id)|\(path)" }

    var body: some View {
        Group {
            if let image, image.of == key {
                drawn(image.drawn).frame(maxWidth: most, maxHeight: most, alignment: .leading)
            } else {
                NoPicture(missing: missing, asked: asked, again: again)
            }
        }
        .task(id: key) { await watch() }
    }

    @ViewBuilder private func drawn(_ image: UIImage) -> some View {
        if let open {
            Image(uiImage: image).resizable().scaledToFit().onTapGesture(perform: open)
        } else {
            Image(uiImage: image).resizable().scaledToFit()
        }
    }

    /// For as long as it is on screen.
    private func watch() async {
        let mine = key
        if image?.of == mine { return }
        image = nil
        missing = false
        asked = false
        let watched = store.lostPictures.watch { [store, path] in
            guard let came = UIImage(data: try await store.fetch(path)) else {
                store.spoiled(path)
                throw CocoaError(.fileReadCorruptFile)
            }
            return came
        }
        picture = watched
        for await news in watched.news {
            switch news {
            case .here(let came):
                image = (of: mine, drawn: came)
                missing = false
                asked = false
            case .missing:
                // Only to whoever asked: many may be lost at once.
                if asked, !missing { AccessibilityNotification.Announcement(String(localized: "Não consegui abrir este arquivo.")).post() }
                missing = true
            }
        }
        watched.forget()
    }

    private func again() {
        asked = true
        missing = false
        picture?.ask()
    }
}

/// Where a picture isn't yet, or didn't come. It takes the same room either way, words and button hidden: asking again moves
/// nothing around it.
private struct NoPicture: View {
    let missing: Bool
    let asked: Bool
    let again: () -> Void

    /// Whoever pressed the button still has it, waiting.
    private var button: Bool { missing || asked }

    var body: some View {
        VStack(spacing: 0) {
            Text("Não consegui abrir este arquivo.")
                .textStyle(.note)
                .foregroundStyle(Theme.text2)
                .multilineTextAlignment(.center)
                .opacity(missing ? 1 : 0)
                .accessibilityHidden(!missing)
                .overlay { if asked, !missing { ProgressView() } }
            Button(action: again) {
                Text("Tentar de novo")
                    .textStyle(.note, .semibold)
                    .foregroundStyle(Theme.actionText)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!missing)
            .opacity(button ? 1 : 0)
            .accessibilityHidden(!button)
        }
        .padding(12)
        .frame(minWidth: 160, idealWidth: 280, minHeight: 120)
        .background(Theme.panel)
        .overlay { if !button { ProgressView() } }
    }
}

/// A picture, full screen: pinch to zoom, share or save.
struct ImageViewer: View {
    let path: String
    let title: String
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var scale: CGFloat = 1
    @State private var sharing: [Any]?

    var body: some View {
        NavigationStack {
            ScrollView([.horizontal, .vertical], showsIndicators: false) {
                RemoteImage(path: path).scaleEffect(scale).gesture(MagnifyGesture().onChanged { scale = max(1, min(5, $0.magnification)) })
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .background(.black)
            .sheetTitle(title)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Fechar") { dismiss() } }
                ToolbarItem(placement: .primaryAction) {
                    Button("Compartilhar", systemImage: "square.and.arrow.up") {
                        Task { if let d = try? await store.fetch(path), let img = UIImage(data: d) { sharing = [img] } }
                    }
                }
            }
            .sheet(isPresented: Binding(get: { sharing != nil }, set: { if !$0 { sharing = nil } })) { ShareSheet(items: sharing ?? []).presentationDetents([.medium, .large]) }
        }
        .preferredColorScheme(.dark)
    }
}

/// A page of the server's in the app, signed in: a file an agent made, a site it's running. A file of a conversation has
/// a button that shares or saves it, as it was sent.
struct ServerPage: View {
    let url: URL
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var shared: URL?
    @State private var opened: URL? // a link the page opened in a new window: here, in its place
    @State private var shown: URL? // what the page shows, for the button to be of what the person sees
    @State private var saver = FileSaver()
    @State private var saved: URL? // what the button brought, to take out once it was shared

    private var file: OpenFile? { shown.flatMap { OpenFile($0, server: store.server.origin) } }

    var body: some View {
        NavigationStack {
            ServerWebView(server: store.server, start: opened ?? url, onOpenWindow: { (opened, shown) = ($0, nil) }, onShown: { shown = $0 }, onDownloaded: { shared = $0 })
            .id(opened ?? url)
            .ignoresSafeArea(edges: .bottom)
            .sheetTitle(url.host?.hasPrefix(String(url.port ?? 0)) == true ? String(localized: "Prévia") : url.lastPathComponent.removingPercentEncoding ?? "")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Fechar") {
                        saver.close()
                        dismiss()
                    }
                }
                if let file {
                    ToolbarItem(placement: .primaryAction) {
                        if saver.saving {
                            ProgressView().accessibilityLabel("Baixando o arquivo…")
                        } else {
                            Button("Compartilhar", systemImage: "square.and.arrow.up") { save(file) }
                        }
                    }
                }
            }
            .sheet(item: $shared, onDismiss: takeOut) { file in ShareSheet(items: [file]).presentationDetents([.medium, .large]) }
        }
        .tint(Theme.accent)
        .onDisappear { saver.close() }
    }

    private func save(_ file: OpenFile) {
        guard shared == nil else { return }
        saver.save({ try await store.bring(file) }) { end in
            switch end {
            case .success(let copy): (saved, shared) = (copy, copy)
            case .failure(let no): store.problem = no.why
            }
        }
    }

    private func takeOut() {
        guard let copy = saved else { return }
        saved = nil
        Task { await ExportFile.erase(copy, after: ExportFile.grace) }
    }
}
