import SwiftUI
import TucanoCore

/// The directory sign-in is separate from invitations and from the QR code for an independent computer.
struct CloudScreen: View {
    let desk: CloudSignIn
    let leave: () -> Void
    @Environment(Servers.self) private var servers
    @Environment(\.scenePhase) private var scene
    @State private var email = ""
    @State private var code = ""
    @FocusState private var focus: CloudSignIn.Step?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    Headline(title: title, subtitle: detail, style: .page)
                    if let problem {
                        Label(problem, systemImage: "exclamationmark.circle.fill")
                            .textStyle(.body, .medium).foregroundStyle(Theme.danger)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if desk.step == .spaces {
                        if desk.busy { ProgressView().frame(maxWidth: .infinity) }
                        ForEach(desk.spaces) { space in row(space) }
                    } else {
                        field
                        Button(action: submit) {
                            if desk.busy { ProgressView().tint(.white) }
                            else if desk.step == .email { Text("Receber código") }
                            else { Text("Entrar") }
                        }
                        .buttonStyle(.big).disabled(desk.busy || !ready).opacity(ready ? 1 : 0.5)
                    }
                    if desk.step == .code {
                        TimelineView(.explicit([desk.resendAt])) { _ in
                            let may = desk.mayResend
                            Button(may ? String(localized: "Enviar outro código") : String(localized: "Daqui a pouco dá para pedir outro")) {
                                code = ""
                                Task { await desk.resend() }
                            }
                            .buttonStyle(QuietButtonStyle(color: Theme.text)).disabled(!may || desk.busy)
                            .frame(maxWidth: .infinity)
                        }
                    }
                    if desk.step != .email {
                        Button("Usar outro e-mail") { email = ""; desk.change() }
                            .buttonStyle(QuietButtonStyle(color: Theme.text)).disabled(desk.busy)
                            .frame(maxWidth: .infinity)
                    }
                }
                .padding(24)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Theme.bg.ignoresSafeArea())
            .navigationTitle(Text(verbatim: "plik.chat"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Voltar", action: leave) }
            }
        }
        .tint(Theme.actionText)
        .onChange(of: desk.step, initial: true) {
            code = ""
            if desk.step == .spaces { email = "" }
            focus = desk.step == .spaces ? nil : desk.step
        }
        .task(id: desk.expiresAt) {
            guard let end = desk.expiresAt else { return }
            try? await Task.sleep(for: .seconds(max(0, end.timeIntervalSinceNow)))
            if !Task.isCancelled { desk.expire() }
        }
        .onChange(of: scene) { if scene == .active { desk.expire() } }
        .onDisappear { desk.close() }
        .announces(desk.busy ? nil : problem ?? title, first: true)
    }

    private var title: String {
        switch desk.step {
        case .email: String(localized: "Entrar com e-mail")
        case .code: String(localized: "Confira seu e-mail")
        case .spaces: String(localized: "Escolha um espaço")
        }
    }

    private var detail: String {
        switch desk.step {
        case .email: String(localized: "Use o e-mail que você confirmou nos seus espaços.")
        case .code: String(localized: "Se \(desk.email) pode entrar aqui, um código de 6 dígitos está a caminho. Ele vale por 10 minutos.")
        case .spaces:
            if desk.spaces.allSatisfy({ servers.at($0.origin) != nil }) {
                String(localized: "Os espaços já estão neste celular. Para entrar com outra conta, esqueça o espaço primeiro.")
            } else {
                String(localized: "Abra um espaço ou toque em Adicionar para guardar mais de um neste celular.")
            }
        }
    }

    private var problem: String? {
        switch desk.problem {
        case .code(let issue): issue.words
        case .expired: String(localized: "O prazo acabou ou seu acesso mudou. Peça outro código.")
        case .unknown where desk.step == .spaces: String(localized: "Não deu para entrar nesse espaço. Escolha outro ou peça um novo código.")
        case .unknown: String(localized: "Não deu para confirmar a entrada. Confira a conexão e peça outro código.")
        case .storage: String(localized: "Não consegui guardar o acesso neste celular. Peça outro código e tente de novo.")
        case .empty: String(localized: "Nenhum espaço disponível para este e-mail.")
        case nil: nil
        }
    }

    @ViewBuilder private var field: some View {
        if desk.step == .email {
            BigField(placeholder: String(localized: "E-mail"), text: $email, focused: focus == .email)
                .focused($focus, equals: .email)
                .keyboardType(.emailAddress).textContentType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                .submitLabel(.send).onSubmit(submit).disabled(desk.busy)
        } else {
            BigField(placeholder: String(localized: "Os 6 dígitos do e-mail"), text: Binding(get: { code }, set: { code = JoinDesk.digits($0) }), focused: focus == .code)
                .focused($focus, equals: .code)
                .keyboardType(.numberPad).textContentType(.oneTimeCode).autocorrectionDisabled()
                .accessibilityLabel("Código").disabled(desk.busy)
        }
    }

    private var ready: Bool {
        desk.step == .email ? !email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty : code.count == JoinDesk.codeLength
    }

    private func submit() {
        guard ready, !desk.busy else { return }
        focus = nil
        if desk.step == .email {
            Task { await desk.sendCode(email) }
        } else {
            let typed = code
            code = ""
            Task { await desk.enter(typed) }
        }
    }

    private func row(_ space: CloudSignIn.Space) -> some View {
        let saved = servers.at(space.origin) != nil
        return VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: space.name).textStyle(.name, .bold).foregroundStyle(Theme.text)
            Text(verbatim: Pairing.name(of: space.origin)).textStyle(.detail).foregroundStyle(Theme.text2)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 20) {
                Button(saved ? String(localized: "Abrir conta salva") : String(localized: "Abrir")) {
                    Task { await desk.choose(space.id) }
                }
                .frame(minHeight: 44)
                if !saved {
                    Button("Adicionar") { Task { await desk.choose(space.id, open: false) } }
                        .frame(minHeight: 44)
                }
            }
            .textStyle(.body, .bold)
        }
        .disabled(desk.busy)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 18).padding(.top, 16).padding(.bottom, 4)
        .background(Theme.panel, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .accessibilityElement(children: .contain)
    }
}
