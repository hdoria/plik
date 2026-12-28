import SwiftUI
import TucanoCore

// That someone paused every agent, said to everyone and not only to who can resume them, where the page says it
// (Paused.tsx): on the tabs as over its list of conversations (Sidebar.tsx), over the field (PostgresAgents.tsx
// ReplyLines), and by the agents that @ offers, over the routines and in the arrival (agents-off.ts). All but the tabs
// say it too where no AI service is here to answer.

/// On a tab: everyone reads it, and an administrator lets them go on.
struct AgentsPaused: View {
    @Environment(Store.self) private var store

    var body: some View {
        if store.paused {
            HStack(spacing: 8) {
                Image(systemName: "pause.circle.fill").symbol(16).foregroundStyle(Theme.warn).accessibilityHidden(true)
                SideOrStack(spacing: 8, stacked: 0) {
                    Text("Agentes pausados").textStyle(.detail, .semibold).foregroundStyle(Theme.text)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if store.isAdmin, store.serves("pauseAgents") {
                        Button { Task { await store.setPaused(false) } } label: {
                            Text("Retomar").textStyle(.detail, .bold).foregroundStyle(Theme.actionText)
                                .frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .padding(.horizontal, 14).frame(minHeight: 44)
            .background(Theme.panel, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
    }
}

/// Over the field, when no reply comes to what is written there.
struct PausedOver: View {
    let conversationId: String
    let thread: String?
    @Environment(Store.self) private var store

    var body: some View {
        let said = store.offOver(conversationId, thread: thread).map(words)
        VStack(spacing: 0) {
            if let said {
                Text(said).textStyle(.pinned).foregroundStyle(Theme.text2)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16).padding(.vertical, 8)
            }
        }
        .announces(said)
    }

    private func words(_ off: AgentAccess.Off) -> String {
        guard let c = store.conversation(conversationId), !c.isChannel, let a = store.agent(c.name) else { return off.words }
        return switch off {
        case .paused: String(localized: "Os agentes estão pausados. Suas mensagens para \(a.name) ficam salvas, mas não vai ter resposta.")
        case .service: String(localized: "Agentes não respondem neste servidor agora. Suas mensagens para \(a.name) ficam salvas, mas não vai ter resposta.")
        }
    }
}

/// By the agents that @ offers, unless it is already said over the field.
struct PausedMention: View {
    let conversationId: String
    let thread: String?
    @Environment(Store.self) private var store

    var body: some View {
        if let off = store.agentsOff, store.offOver(conversationId, thread: thread) == nil {
            Text(off.words).textStyle(.note).foregroundStyle(Theme.text2)
                .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16)
        }
    }
}

/// Over the routines: none of them runs while this lasts.
struct PausedNow: View {
    let off: AgentAccess.Off

    var body: some View {
        Text(off.words).textStyle(.detail).foregroundStyle(Theme.text2)
            .fixedSize(horizontal: false, vertical: true)
    }
}

extension AgentAccess.Off {
    var words: String {
        switch self {
        case .paused: String(localized: "Os agentes estão pausados agora.")
        case .service: String(localized: "Agentes não respondem neste servidor agora.")
        }
    }
}

extension View {
    /// VoiceOver says it when it changes with this on screen, in the tab that is shown, as the page's `aria-live` does. What was there
    /// already is read in its place. `first`: it is said to the end, also when the focus goes to a field meanwhile.
    func announces(_ words: String?, first: Bool = false) -> some View { modifier(Announces(words: words, first: first)) }
}

private struct Announces: ViewModifier {
    let words: String?
    @Environment(\.tabShown) private var tabShown // the tabs behind this one stay on screen, unseen (Root.swift)
    @State private var shown = false // not under another screen, which may say the same
    let first: Bool

    func body(content: Content) -> some View {
        content
            .onAppear { shown = true }
            .onDisappear { shown = false }
            .onChange(of: words) { if shown, tabShown, let words { UIAccessibility.post(notification: .announcement, argument: first ? Self.uncut(words) : words) } }
    }

    private static func uncut(_ words: String) -> NSAttributedString {
        NSAttributedString(string: words, attributes: [.accessibilitySpeechAnnouncementPriority: UIAccessibilityPriority.high.rawValue])
    }
}
