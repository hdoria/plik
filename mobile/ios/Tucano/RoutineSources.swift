import SwiftUI
import TucanoCore
import UIKit

// What a routine can look up by itself (RoutineSources.tsx), read while it's on screen.

extension Store: SourcesServer {}
extension Store: RoutineServer {}

extension Store {
    /// A routine opens for editing or to show its sources or webhook deliveries.
    func opens(_ r: Routine) -> Bool { canEdit(r) || servesSources || servesRoutineWebhooks }
}

extension View {
    /// Reads them while the screen shows, and has VoiceOver say the answer. Goes on the screen: a row comes and goes.
    /// `choice`: what is picked in the routine's form.
    func routineSources(_ shelf: Binding<SourcesShelf?>, of routine: Routine?, choice: RoutineChoice? = nil) -> some View {
        modifier(SourcesReader(shelf: shelf, routine: routine, choice: choice))
    }
}

private var unsavedWords: String { String(localized: "Salve para ver o que a rotina pode consultar com essa escolha.") }

private struct SourcesReader: ViewModifier {
    @Binding var shelf: SourcesShelf?
    let routine: Routine?
    let choice: RoutineChoice?
    @Environment(Store.self) private var store

    private struct News: Equatable { let text: String; let failed: Bool }
    /// Nothing while it waits: only an answer is worth a word.
    private var news: News? {
        guard let shelf, store.servesSources else { return nil }
        return switch shelf.shown(choice) {
        case .unsaved: News(text: unsavedWords, failed: false)
        case .failed: News(text: String(localized: "Não consegui carregar esta parte."), failed: true)
        case .sources(let sources): News(text: sources.said(shared: shelf.shared).whole, failed: false)
        case .waiting: nil
        }
    }

    func body(content: Content) -> some View {
        content
            .onAppear(perform: open)
            .onChange(of: routine?.id) { open() } // a new one's form may find it on the server, still open
            .onDisappear {
                if let shelf { store.hides(shelf) }
                shelf = nil // back on screen, it is read anew
            }
            .onChange(of: news) {
                guard let news else { return }
                announce(news.text, failed: news.failed)
            }
    }

    private func open() { if shelf == nil, let routine { shelf = store.sourcesShelf(routine) } }
}

/// The part of a routine's screen that says them. Not there when the server doesn't answer for them.
struct RoutineSourcesSection: View {
    let shelf: SourcesShelf?
    var choice: RoutineChoice?
    @Environment(Store.self) private var store

    var body: some View {
        if let shelf, store.servesSources {
            Section("Fontes") {
                switch shelf.shown(choice) {
                case .unsaved:
                    Text(unsavedWords).foregroundStyle(Theme.text2)
                case .failed:
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Não consegui carregar esta parte.").foregroundStyle(Theme.danger)
                        Button("Tentar de novo") { Task { await shelf.load() } }.buttonStyle(.bordered).controlSize(.small)
                    }
                case .sources(let sources):
                    let said = sources.said(shared: shelf.shared)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(said.text)
                        if let note = said.note { Text(note).font(.footnote).foregroundStyle(Theme.text2) }
                    }
                    .accessibilityElement(children: .combine)
                case .waiting:
                    if store.phase == .offline {
                        Text("Sem conexão: tentando de novo").foregroundStyle(Theme.text2)
                    } else {
                        Text("Carregando…").foregroundStyle(Theme.text2)
                    }
                }
            }
        }
    }
}

/// A routine, opened for editing or for reading its sources and webhook deliveries.
struct OpenRoutine: View {
    let routine: Routine
    @Environment(Store.self) private var store
    @State private var edits: Bool? // as it opened: a form isn't swapped for another screen under whoever is writing in it

    var body: some View {
        Group {
            if edits ?? store.canEdit(routine) { RoutineEditor(existing: routine) } else { RoutineSourcesSheet(routine: routine) }
        }
        .onAppear { if edits == nil { edits = store.canEdit(routine) } }
    }
}

/// The routine’s sources and webhook deliveries for people with read access.
private struct RoutineSourcesSheet: View {
    let routine: Routine
    @State private var shelf: SourcesShelf?
    @State private var webhook: RoutineWebhookShelf?

    var body: some View {
        NavigationStack {
            Form {
                WholeTitle()
                RoutineSourcesSection(shelf: shelf)
                RoutineWebhookSection(shelf: webhook)
            }
            .scrollContentBackground(.hidden).background(Theme.bg)
            .formTitle(routine.name)
            .routineSources($shelf, of: routine)
            .routineWebhook($webhook, of: routine)
            .discardGuard("Fechar", dirty: false, webhook: webhook)
        }
        .tint(Theme.tint)
        .presentationDetents([.medium, .large])
    }
}

/// Says to a screen reader what just showed up on the screen.
func announce(_ said: String, failed: Bool = false) {
    var words = AttributedString(said)
    // A failure isn't left out because something else is being said.
    words.accessibilitySpeechAnnouncementPriority = failed ? .high : .default
    AccessibilityNotification.Announcement(words).post()
}
