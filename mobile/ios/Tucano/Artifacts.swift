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
                    RemoteImage(path: a.path).frame(maxWidth: 280, maxHeight: 280, alignment: .leading)
                        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                        .onTapGesture { viewing = a }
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
                Text(a.title.flatMap { $0.isEmpty ? nil : $0 } ?? a.name).font(.subheadline.weight(.semibold)).lineLimit(1)
                Text([Self.word(a.kind), a.size.map { ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file) }].compactMap { $0 }.joined(separator: " · ")).font(.caption).foregroundStyle(Theme.text3)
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

/// A picture of the server's, fetched signed in.
struct RemoteImage: View {
    let path: String
    @Environment(Store.self) private var store
    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        Group {
            if let image { Image(uiImage: image).resizable().scaledToFit() }
            else if failed { Image(systemName: "photo").font(.title).foregroundStyle(Theme.text3).frame(width: 120, height: 90).background(Theme.panel) }
            else { ProgressView().frame(width: 160, height: 120).background(Theme.panel) }
        }
        .task(id: path) {
            do { image = UIImage(data: try await store.fetch(path)) ; failed = image == nil } catch { failed = true }
        }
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
            .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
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
    @Environment(Servers.self) private var servers
    @Environment(\.dismiss) private var dismiss
    @State private var shared: URL?
    @State private var opened: URL? // a link the page opened in a new window: here, in its place
    @State private var shown: URL? // what the page shows, for the button to be of what the person sees
    @State private var saver = FileSaver()
    @State private var saved: URL? // what the button brought, to take out once it was shared

    private var file: OpenFile? { shown.flatMap { OpenFile($0, server: store.server.origin) } }

    var body: some View {
        NavigationStack {
            Group {
                if let token = servers.token(for: store.server) {
                    ServerWebView(server: store.server, token: token, start: opened ?? url, onOpenWindow: { (opened, shown) = ($0, nil) }, onShown: { shown = $0 }, onDownloaded: { shared = $0 })
                        .id(opened ?? url)
                }
            }
            .ignoresSafeArea(edges: .bottom)
            .navigationTitle(url.host?.hasPrefix(String(url.port ?? 0)) == true ? String(localized: "Prévia") : url.lastPathComponent.removingPercentEncoding ?? "")
            .navigationBarTitleDisplayMode(.inline)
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
