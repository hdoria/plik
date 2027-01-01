import SwiftUI
import TucanoCore
import UIKit

extension Store: RoutineWebhookServer {}

extension View {
    func routineWebhook(_ shelf: Binding<RoutineWebhookShelf?>, of routine: Routine?) -> some View {
        modifier(RoutineWebhookReader(shelf: shelf, routine: routine))
    }
}

private struct RoutineWebhookReader: ViewModifier {
    @Binding var shelf: RoutineWebhookShelf?
    let routine: Routine?
    @Environment(Store.self) private var store

    func body(content: Content) -> some View {
        content
            .onAppear { if shelf == nil, let routine { shelf = store.webhookShelf(routine) } }
            .onDisappear {
                if let shelf { store.hides(shelf) }
                shelf = nil
            }
    }
}

struct RoutineWebhookSection: View {
    let shelf: RoutineWebhookShelf?
    /// Read the form's current save state even from actions drawn before saving began.
    var held: Binding<Bool> = .constant(false)
    @Environment(Store.self) private var store

    var body: some View {
        if let shelf, store.servesRoutineWebhooks {
            if shelf.view?.manageable != false || shelf.notice != nil {
                Section("Webhook do GitHub") {
                    if let notice = shelf.notice { Text(notice.words).foregroundStyle(Theme.danger) }
                    if let view = shelf.view {
                        if view.manageable { RoutineWebhookSettings(shelf: shelf, hook: view.hook, held: held) }
                    } else if shelf.notice == nil {
                        if store.phase == .offline {
                            Text("Sem conexão: tentando de novo").foregroundStyle(Theme.text2)
                        } else {
                            ProgressView("Carregando…")
                        }
                    }
                    if shelf.view == nil, shelf.notice != nil {
                        Button("Tentar de novo") { Task { await shelf.load() } }.disabled(shelf.busy || !store.isLive)
                    }
                }
            }
            if let view = shelf.view, view.hook != nil || !view.deliveries.isEmpty {
                Section("Entregas recentes") {
                    if view.deliveries.isEmpty { Text("Nenhuma entrega recebida.").foregroundStyle(Theme.text2) }
                    ForEach(view.deliveries) { delivery in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(delivery.status.words)
                            if let execution = delivery.execution { Text(execution.words).foregroundStyle(Theme.text2) }
                            Text(Date(timeIntervalSince1970: delivery.at / 1000).said(.dateTime.day().month().hour().minute()))
                                .font(.caption).foregroundStyle(Theme.text2)
                        }
                        .accessibilityElement(children: .combine)
                    }
                    Button("Atualizar entregas") { Task { await shelf.load() } }.disabled(shelf.busy || !store.isLive)
                }
            }
        }
    }
}

private struct RoutineWebhookSettings: View {
    private struct Rotation {
        let target: RoutineWebhookShelf.EditTarget
        let repository: String
    }

    let shelf: RoutineWebhookShelf
    let hook: RoutineWebhookView.Hook?
    let held: Binding<Bool>
    @State private var repository = ""
    @State private var rotation: Rotation?
    @State private var removing: RoutineWebhookShelf.EditTarget?
    @State private var copiedSecret = false

    var body: some View {
        Group {
            TextField("Repositório (dono/nome)", text: repositoryInput)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .disabled(still)
            if let hook {
                Text(verbatim: hook.url).font(.footnote).fixedSize(horizontal: false, vertical: true)
                Button("Copiar endereço") {
                    UIPasteboard.general.string = hook.url
                    announce(String(localized: "Copiado"))
                }
                Button("Trocar endereço e segredo") {
                    if !held.wrappedValue, let target = shelf.editTarget(for: hook.id) {
                        rotation = Rotation(target: target, repository: repository)
                    }
                }
                    .disabled(still || emptyRepository)
                    .confirmationDialog("Trocar endereço e segredo", isPresented: Binding(get: { rotation != nil }, set: { if !$0 { rotation = nil } }), titleVisibility: .visible, presenting: rotation) { intent in
                        Button("Trocar endereço e segredo", role: .destructive) { configure(intent.repository, targeting: intent.target) }
                    } message: { _ in
                        Text("O endereço e o segredo atuais deixarão de funcionar.")
                    }
                DangerButton("Desativar webhook") {
                    if !held.wrappedValue { removing = shelf.editTarget(for: hook.id) }
                }
                    .disabled(still)
                    .confirmationDialog("Desativar webhook", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible, presenting: removing) { target in
                        Button("Desativar webhook", role: .destructive) {
                            edit { await shelf.remove(targeting: target) }
                        }
                    } message: { _ in
                        Text("Novas entregas não vão mais iniciar esta rotina.")
                    }
            } else {
                Button("Configurar webhook") {
                    if let target = shelf.editTarget(for: nil) { configure(repository, targeting: target) }
                }
                .disabled(still || emptyRepository)
            }
            if let secret = shelf.secret {
                Text("Adicione o endereço como webhook do repositório no GitHub, selecione application/json e Issues e cole o segredo.").foregroundStyle(Theme.text2)
                Text("Copie o segredo agora. Ele só aparece uma vez.").foregroundStyle(Theme.text2)
                LabeledContent("Segredo de assinatura") {
                    Text(verbatim: secret).font(.footnote).privacySensitive()
                }
                Button("Copiar segredo") {
                    guard shelf.secret == secret else { return }
                    UIPasteboard.general.setItems(
                        [["public.utf8-plain-text": secret]],
                        options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(120)]
                    )
                    copiedSecret = true
                    announce(String(localized: "Segredo copiado."))
                }
                if copiedSecret { Text("Segredo copiado.").foregroundStyle(Theme.text2) }
                Button("Fechar") { shelf.dismissSecret() }
            }
        }
        .onChange(of: hook?.id, initial: true) {
            repository = hook?.repository ?? ""
            rotation = nil
            removing = nil
        }
        .onChange(of: shelf.secret) { copiedSecret = false }
    }

    private var still: Bool { shelf.busy || held.wrappedValue }
    private var emptyRepository: Bool { repository.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var repositoryInput: Binding<String> {
        Binding(get: { repository }, set: { if !held.wrappedValue { repository = $0 } })
    }

    private func configure(_ repository: String, targeting target: RoutineWebhookShelf.EditTarget) {
        edit { await shelf.configure(repository, targeting: target) }
    }

    private func edit(_ change: @escaping @MainActor () async -> Void) {
        guard !held.wrappedValue else { return }
        Task {
            guard !held.wrappedValue else { return }
            await change()
        }
    }
}

private extension RoutineWebhookShelf.Notice {
    var words: LocalizedStringKey {
        switch self {
        case .unavailable: "Não consegui carregar o webhook."
        case .refused: "Não consegui alterar o webhook."
        case .unconfirmed: "Não consegui confirmar a alteração. Confira o webhook antes de tentar de novo."
        }
    }
}

private extension RoutineWebhookView.Delivery.Status {
    var words: LocalizedStringKey {
        switch self {
        case .accepted: "Entrega aceita"
        case .ignored: "Entrega ignorada"
        }
    }
}

private extension RoutineWebhookView.Delivery.Execution {
    var words: LocalizedStringKey {
        switch self {
        case .pending: "Na fila"
        case .running: "Em execução"
        case .done: "Concluída"
        case .failed: "Falhou"
        case .refused: "Recusada"
        case .cancelled: "Cancelada"
        }
    }
}
