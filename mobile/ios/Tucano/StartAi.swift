import SwiftUI
import TucanoCore

/// Who will talk to the first agent, once the team that came with the installation is in: the answer decides which AI to
/// connect, as on the page (AiStep in src/renderer/src/components/FirstSetup.tsx). `done`: one is connected, here or on
/// another device. `later`: it stays for later. (StartAi.tsx)
struct AiStep: View {
    @Environment(Store.self) private var store
    let step: Int
    let of: Int
    let back, done, later: () -> Void
    @State private var adding: AddAiSheet.Only?
    @State private var covered = false // until the sheet is gone: closing it lets go of a sign-in that may be ending
    @State private var kept: Agent? // as it was once nothing is missing, while the step goes out

    private var agent: Agent? { store.firstSetup?.agentId.flatMap(store.agent) ?? kept }
    private var name: String { agent?.name ?? String(localized: "o agente") }
    private var over: Bool { !store.lacksAi && !covered && store.phase != .signedOut }

    var body: some View {
        VStack(spacing: 0) {
            OnboardingBar(back: back, step: step, of: of).padding(.horizontal, 24).padding(.top, 8)
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let agent { AgentFace(agent: agent, size: 64) }
                    Headline(title: String(localized: "Quem vai falar com \(name)?"), subtitle: String(localized: "\(name) precisa de uma IA para responder. O tipo depende de quem vai usar."), style: .person)
                    option("A equipe", "Com a chave de API de um provedor, cobrada por uso. Responde a todos, inclusive você.", nil, .key)
                    option("Só eu, por enquanto", "Com a minha assinatura do Claude, ChatGPT ou Grok.", String(localized: "Com ela, \(name) não responde à equipe até você liberar a conta para todos."), .plan)
                    if agent?.shownInTest == true {
                        Text(verbatim: String(localized: "\(name) está em teste, como o resto do time que entrou. As pessoas só veem um agente depois que você libera, na página dele."))
                            .textStyle(.detail).foregroundStyle(Theme.text2).fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(.horizontal, 20).padding(.top, 16).padding(.bottom, 20)
            }
        }
        .safeAreaInset(edge: .bottom) {
            Button("Conectar depois", action: later).buttonStyle(.quiet)
                .padding(.horizontal, 24).padding(.vertical, 8).background(Theme.bg)
        }
        .background(Theme.bg.ignoresSafeArea())
        .sheet(item: $adding, onDismiss: { covered = false }) { AddAiSheet(store, only: $0) }
        .onChange(of: agent, initial: true) { if let now = $1 { kept = now } }
        .onChange(of: over, initial: true) { if $1 { done() } }
    }

    private func option(_ title: LocalizedStringKey, _ about: LocalizedStringKey, _ strong: String?, _ opens: AddAiSheet.Only) -> some View {
        Button {
            covered = true
            adding = opens
        } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).textStyle(.message, .bold).foregroundStyle(Theme.text)
                    Text(about).textStyle(.detail).foregroundStyle(Theme.text2)
                    if let strong { Text(verbatim: strong).textStyle(.detail, .semibold).foregroundStyle(Theme.text) }
                }
                .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.text3).accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .card()
        }
        .buttonStyle(.plain)
    }
}
