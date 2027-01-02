import SwiftUI
import TucanoCore

struct FormRecovery: View {
    let session: FormSession
    let ready: Bool
    let busy: Bool
    let send: (FormIntent) -> Void
    @Environment(Store.self) private var store
    @State private var confirming = false

    var body: some View {
        if session.current, session.pending, !busy {
            VStack(alignment: .leading, spacing: 8) {
                if store.forms.storageProblem {
                    Text("Não consegui guardar o rascunho neste iPhone. Mantenha o formulário aberto.").foregroundStyle(Theme.danger)
                }
                if session.creating {
                    if session.waitingForList {
                        Text("O servidor confirmou a criação. Ainda não consegui abrir o item na lista.")
                    } else {
                        Text("Não consegui confirmar a criação. Seu texto continua aqui.")
                    }
                    HStack {
                        Button("Conferir de novo") { send(.check) }
                        if session.action == .retry {
                            Button("Tentar de novo") { send(.retry) }.disabled(!ready)
                        } else if session.action == .confirm {
                            Button("Criar outro") { confirming = true }.disabled(!ready)
                        }
                    }
                    .buttonStyle(.bordered)
                } else if session.action == .edit {
                    if session.conflict {
                        Text("O original mudou no servidor. Revise suas alterações antes de salvar.")
                    }
                    if session.needsClockCorrection {
                        Text("Rotina salva. Falta ajustar o horário. Salve de novo para concluir.")
                    } else if !session.conflict {
                        Text("Encontrei o original. Salve para aplicar suas alterações nele.")
                    }
                }
            }
            .font(.subheadline)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal).padding(.vertical, 8).background(Theme.panel)
            .confirmationDialog("Criar outro item?", isPresented: $confirming, titleVisibility: .visible) {
                Button("Criar outro", role: .destructive) { send(.another) }
                Button("Cancelar", role: .cancel) {}
            } message: {
                Text("O primeiro pedido ainda pode aparecer. Se continuar, você pode ficar com dois itens.")
            }
        }
    }
}

struct FormRows: View {
    let kind: FormKind
    let resume: () -> Void
    let open: (String) -> Void
    @Environment(Store.self) private var store

    var body: some View {
        if store.forms.storageProblem {
            LoadFailed { Task { await store.reload() } }
        }
        if store.forms.pending(kind) {
            Button("Continuar rascunho", systemImage: "square.and.pencil", action: resume)
        }
        if let notice = store.forms.notice(kind) {
            Section {
                Text("O primeiro pedido também foi salvo.")
                Button("Abrir original") {
                    store.forms.dismiss(notice)
                    open(notice.item)
                }
                Button("Dispensar") { store.forms.dismiss(notice) }
            }
        }
    }
}
