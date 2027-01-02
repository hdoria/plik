import SwiftUI
import TucanoCore
import UIKit

/// What came with a message: pictures inline, the rest as cards that open the file.
struct ArtifactStrip: View {
    let artifacts: [Artifact]
    var side = HorizontalAlignment.leading // the end, for what whoever holds the phone sent
    @Environment(Store.self) private var store
    @State private var viewing: Artifact?

    var body: some View {
        VStack(alignment: side, spacing: 8) {
            ForEach(artifacts) { a in
                if a.kind == "image" {
                    RemoteImage(path: a.path, name: a.called, most: 280, side: side) { viewing = a }
                        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                } else {
                    Button { store.page = URL(string: a.path, relativeTo: store.server.origin.appendingPathComponent(""))?.absoluteURL } label: { card(a) }.buttonStyle(.plain)
                }
            }
        }
        .fullScreenCover(item: $viewing) { a in ImageViewer(path: a.path, title: a.called) }
    }

    private func card(_ a: Artifact) -> some View {
        HStack(spacing: 12) {
            IconTile(systemImage: Self.icon(a.kind), size: 40)
            VStack(alignment: .leading, spacing: 2) {
                Text(a.called).font(.subheadline.weight(.semibold)).lines(1)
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
    /// The picture on screen, or why it isn't there. nil: it is on its way.
    typealias Now = Result<UIImage, NotSaved>?

    let path: String
    let name: String // what a screen reader says of it
    var most: CGFloat? // how wide and how tall it may be
    var side = HorizontalAlignment.leading // where it goes in that, when it is narrower
    var open: (() -> Void)? // a tap on it, once it is there
    var onNow: ((Now) -> Void)? // told what there is of it, each time that changes
    @Environment(Store.self) private var store
    @State private var image: (of: String, drawn: UIImage)?
    @State private var missing = false
    @State private var asked = false // the person asked for it again, and it hasn't come since
    @State private var picture: LostPictures<UIImage>.Picture?

    private var key: String { "\(store.server.id)|\(path)" }

    var body: some View {
        Group {
            if let image, image.of == key {
                drawn(image.drawn)
                    .clipShape(RoundedRectangle(cornerRadius: most == nil ? 0 : 16, style: .continuous)) // its own corners, when it is narrower
                    .frame(maxWidth: most, maxHeight: most, alignment: Alignment(horizontal: side, vertical: .center))
            } else {
                NoPicture(missing: missing, asked: asked, again: again)
            }
        }
        .task(id: key) { await watch() }
    }

    @ViewBuilder private func drawn(_ image: UIImage) -> some View {
        if let open {
            Image(uiImage: image).resizable().scaledToFit().onTapGesture(perform: open)
                .accessibilityLabel(name)
                .accessibilityAddTraits(.isButton)
                .accessibilityAction(.default, open)
        } else {
            Image(uiImage: image).resizable().scaledToFit().accessibilityLabel(name)
        }
    }

    /// For as long as it is on screen.
    private func watch() async {
        let mine = key
        if image?.of == mine { return }
        image = nil
        missing = false
        asked = false
        onNow?(nil)
        let watched = store.lostPictures.watch { [store, path, onNow] in
            do {
                guard let came = UIImage(data: try await store.fetch(path)) else {
                    store.spoiled(path)
                    throw CocoaError(.fileReadCorruptFile)
                }
                return came
            } catch {
                // Known before the place says so: it is asked for a few times first.
                if !Task.isCancelled { onNow?(.failure(NotSaved(error))) }
                throw error
            }
        }
        picture = watched
        for await news in watched.news {
            switch news {
            case .here(let came):
                image = (of: mine, drawn: came)
                missing = false
                asked = false
                onNow?(.success(came))
            case .missing:
                missing = true
            }
        }
        watched.forget()
    }

    private func again() {
        asked = true
        missing = false
        onNow?(nil)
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
        // Only to whoever asked: many may be lost at once.
        .announces(missing && asked ? String(localized: "Não consegui abrir este arquivo.") : nil)
    }
}

/// A picture, full screen: pinch to zoom, share or save.
struct ImageViewer: View {
    let path: String
    let title: String
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var scale: CGFloat = 1
    @State private var now: RemoteImage.Now = nil
    @State private var sharing: [Any]?

    /// Why the picture isn't there.
    private var why: String? { if case .failure(let no) = now { no.why } else { nil } }

    var body: some View {
        NavigationStack {
            ScrollView([.horizontal, .vertical], showsIndicators: false) {
                RemoteImage(path: path, name: title, onNow: { now = $0 }).scaleEffect(scale).gesture(MagnifyGesture().onChanged { scale = max(1, min(5, $0.magnification)) })
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .background(.black)
            .sheetTitle(title)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Fechar") { dismiss() } }
                ToolbarItem(placement: .primaryAction) { shareButton }
            }
            .sheet(isPresented: Binding(get: { sharing != nil }, set: { if !$0 { sharing = nil } })) { ShareSheet(items: sharing ?? []).presentationDetents([.medium, .large]) }
        }
        .preferredColorScheme(.dark)
    }

    private var shareButton: some View {
        Button("Compartilhar", systemImage: "square.and.arrow.up", action: share)
            .disabled(now == nil)
            .opacity(why == nil ? 1 : 0.4)
            .accessibilityHint(why ?? "")
    }

    /// Shares what is on screen, without asking for it again. With nothing there, says why.
    private func share() {
        guard sharing == nil else { return }
        switch now {
        case .success(let picture): sharing = [picture]
        case .failure(let no): store.problem = no.why
        case nil: break
        }
    }
}

/// A page of the server's in the app, signed in: a file an agent made, a site it's running. A file of a conversation has
/// a button that shares or saves it, as it was sent.
struct ServerPage: View {
    let url: URL
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var files = PageFiles() // what the page downloads and what the button brought, one at a time
    @State private var opened: URL? // a link the page opened in a new window: here, in its place
    @State private var shown: URL? // what the page shows, for the button to be of what the person sees
    @State private var saver = FileSaver()
    @State private var saved: URL? // what the button brought, to take out once it was shared

    private var file: OpenFile? { shown.flatMap { OpenFile($0, server: store.server.origin) } }
    private var title: String {
        if url.host?.hasPrefix(String(url.port ?? 0)) == true { return String(localized: "Prévia") }
        if url.path().hasSuffix("/brand/legal/privacy") { return String(localized: "Política de privacidade") }
        return url.lastPathComponent.removingPercentEncoding ?? ""
    }

    var body: some View {
        NavigationStack {
            ServerWebView(server: store.server, start: opened ?? url, files: files, onOpenWindow: { (opened, shown) = ($0, nil) }, onShown: { shown = $0 }, onLost: { store.problem = $0.why })
            .id(opened ?? url)
            .ignoresSafeArea(edges: .bottom)
            .sheetTitle(title)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Fechar") {
                        saver.close()
                        files.close()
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
            .sheet(item: $files.offered, onDismiss: takeOut) { file in ShareSheet(items: [file]).presentationDetents([.medium, .large]) }
        }
        .tint(Theme.tint)
        .onDisappear { saver.close() }
        .onChange(of: store.phase) { if $1 == .signedOut { saver.close() } }
        .holds(files, store)
    }

    private func save(_ file: OpenFile) {
        guard files.offered == nil else { return }
        saver.save({ try await store.bring(file) }) { end in
            switch end {
            case .success(let copy):
                saved = copy
                files.offer(copy)
            case .failure(let no): store.problem = no.why
            }
        }
    }

    private func takeOut() {
        guard let copy = files.next(), copy == saved else { return }
        saved = nil
        Task { await ExportFile.erase(copy, after: ExportFile.grace) }
    }
}
