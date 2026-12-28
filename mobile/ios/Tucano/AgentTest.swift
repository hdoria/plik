import SwiftUI
import TucanoCore
import UIKit

// An agent in test: made, and seen only by who manages agents, until one of them releases it to the team. There is no way
// back to test.

extension Store: AgentServer {}

/// Whether a new agent starts in test, where that is offered (Store.testsAgents(first:)).
struct TestFirst: View {
    @Binding var testing: Bool

    var body: some View {
        Toggle(isOn: $testing) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Testar antes de liberar para a equipe")
                Text("Até você liberar, só quem gerencia agentes vê este agente, e ele não lê o que está aberto a todos os agentes.").font(.footnote).foregroundStyle(Theme.text3)
            }
        }
    }
}

/// "Em teste", by the agent's name.
struct TestBadge: View {
    let agent: Agent

    var body: some View {
        if agent.shownInTest {
            Text("Em teste").textStyle(.label, .semibold).foregroundStyle(Theme.text2).lineLimit(1).fixedSize()
                .padding(.horizontal, 8).padding(.vertical, 2)
                .background(Theme.panel, in: Capsule())
        }
    }
}

/// What being in test means, with the way out for who may give it.
private struct AgentInTest: View {
    let agent: Agent
    /// Whether a tap was meant for it.
    let takes: () -> Bool
    @Environment(Store.self) private var store

    var body: some View {
        if agent.shownInTest {
            VStack(alignment: .leading, spacing: 8) {
                Text("\(String(localized: "Em teste. Só quem gerencia agentes vê \(agent.name), e só em conversa privada.")) \(String(localized: "Até ser liberado, não lê o que está aberto a todos os agentes."))" as String)
                    .textStyle(.pinned).foregroundStyle(Theme.text2).fixedSize(horizontal: false, vertical: true)
                if store.releases(agent) {
                    Button("Liberar para a equipe") { if takes() { Task { await release() } } }
                        .textStyle(.detail, .semibold).foregroundStyle(Theme.actionText)
                        .frame(minHeight: 44).contentShape(Rectangle())
                        .buttonStyle(.plain)
                        .disabled(store.releasing(agent.id))
                        .opacity(store.releasing(agent.id) ? 0.5 : 1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 14).padding(.vertical, 10)
            .background(Theme.panel, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
    }

    private func release() async {
        do {
            guard try await store.releaseAgent(agent.id) else { return }
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            store.notice = String(localized: "\(agent.name) já está disponível para a equipe.")
        } catch { store.problem = error.localizedDescription }
    }
}

/// On its page, which opens under the finger: the second tap of a double tap on its card, or on the button that made it,
/// releases nobody. Only since when it is there counts, not where: scrolling moves it too.
struct AgentInTestOnPage: View {
    let agent: Agent
    @Environment(Store.self) private var store
    @Environment(\.tabShown) private var tabShown // the tabs behind this one stay on screen, unseen (Root.swift)
    @State private var standing = Standing()
    @State private var shown = false // not under another screen

    var body: some View {
        AgentInTest(agent: agent) { standing.takes(store) }
            .stands($standing, among: "\(shown && tabShown) \(store.releases(agent))")
            .onAppear { shown = true }
            .onDisappear { shown = false }
    }
}

/// Over the field of its conversation. It comes down when anything under it goes, as the agent's request once closed, and
/// the second tap of a double tap there releases nobody.
struct AgentInTestOver: View {
    let agent: Agent
    @Environment(Store.self) private var store
    @State private var standing = Standing()
    @State private var place = Standing()

    var body: some View {
        AgentInTest(agent: agent) { standing.takes(store, place: place) }
            .ends($place)
            .stands($standing, among: agent.id)
            .padding(.horizontal, 12).padding(.bottom, 8)
    }
}
