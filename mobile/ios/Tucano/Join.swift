import PhotosUI
import SwiftUI
import TucanoCore
import UIKit

/// "Eduardo te chamou pro time": the first of the invitee's three steps (then O combinado and the
/// team, in OnboardingFlow). A name and what they do, and in: the server makes this person and a
/// key of theirs, kept on this phone like any other. What they do is saved as their "about" once
/// the Tucano is open (OnboardingMemo). By a link for several people, their email and the code sent
/// to it come first; by an invite made for an address, only the code (JoinDesk).
struct InviteSheet: View {
    let pairing: Pairing
    var joined: (Server) -> Void
    @Environment(Servers.self) private var servers
    @Environment(\.dismiss) private var dismiss
    @State private var desk: JoinDesk
    @State private var email = ""
    @State private var code = ""
    @State private var name = ""
    @State private var role: String? // one of the chips
    @ScaledMetric(relativeTo: .subheadline) private var otherWidth: CGFloat = 96
    @ScaledMetric(relativeTo: .subheadline) private var otherTyped: CGFloat = 180
    @State private var other = "" // or their own words
    @FocusState private var focus: Field?
    private enum Field { case email, code, name, other }

    init(pairing: Pairing, joined: @escaping (Server) -> Void) {
        self.pairing = pairing
        self.joined = joined
        _desk = State(initialValue: JoinDesk(pairing, device: UIDevice.current.name) { Spoken.shared.isEnglish ? "en" : "pt" })
    }

    private static var roles: [String] { [String(localized: "Atendimento"), String(localized: "Vendas"), String(localized: "Marketing"), String(localized: "Financeiro")] }

    var body: some View {
        VStack(spacing: 0) {
            OnboardingBar(back: { dismiss() }, step: 1, of: 3)
                .padding(.horizontal, 24).padding(.top, 8)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    invitation.padding(.top, 22)

                    if desk.changed {
                        Text(Self.changed).textStyle(.body, .medium).foregroundStyle(Theme.text)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.top, 22)
                    }
                    Text(heading).titleStyle(.page).foregroundStyle(Theme.text)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                        .padding(.top, 34)
                    if let detail {
                        Text(detail)
                            .textStyle(.body).foregroundStyle(Theme.text2).fixedSize(horizontal: false, vertical: true)
                            .padding(.top, 8)
                    }
                    switch desk.step {
                    case .email: emailField
                    case .code: codeField
                    case .one, .name: nameFields
                    case .reading, .confirm, .noCode, .stopped: EmptyView()
                    }

                    if let words = desk.problem?.words {
                        Label(words, systemImage: "exclamationmark.circle.fill")
                            .textStyle(.body, .medium).foregroundStyle(Theme.danger)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.top, 18)
                    }
                }
                .padding(.horizontal, 24).padding(.bottom, 24)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 12) {
                Button(action: go) {
                    if desk.busy { ProgressView().tint(.white) } else { Text(button) }
                }
                .buttonStyle(.big)
                .disabled(desk.busy || !ready)
                .opacity(ready ? 1 : 0.5)
                if !desk.over {
                    Text("Seu acesso é só seu. Dá pra sair e apagar seus dados quando quiser.")
                        .textStyle(.note).foregroundStyle(Theme.text3).multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.horizontal, 24).padding(.top, 10).padding(.bottom, 8)
            .background(Theme.bg)
        }
        .background(Theme.bg.ignoresSafeArea())
        .tint(Theme.actionText)
        .task { await desk.open() }
        .onDisappear { desk.close() }
        .onChange(of: desk.suggested) { if name.isEmpty, let suggested = desk.suggested { name = suggested } }
        .onChange(of: desk.step) {
            if desk.step != .code { code = "" } // only while it is asked for
            // The field of the step before is gone: nobody is typing.
            switch desk.next {
            case .email: focus = .email
            case .code: focus = .code
            case .name: focus = .name
            case nil: break
            }
        }
        .announces(said, first: true)
    }

    /// What a screen reader hears when it changes: what went wrong, an invite that changed, or the next step.
    private var said: String? {
        if desk.busy { return nil }
        return desk.problem?.words ?? (desk.changed ? Self.changed : [heading, detail].compactMap { $0 }.joined(separator: ". "))
    }

    private static var changed: String { String(localized: "O convite mudou enquanto esta página estava aberta. Confira e confirme de novo.") }

    private var heading: String {
        switch desk.step {
        case .reading: desk.problem == nil ? String(localized: "Carregando…") : String(localized: "Não deu pra conectar")
        case .one, .name: String(localized: "Como te chamam?")
        case .confirm: String(localized: "Confirme seu e-mail")
        case .email: String(localized: "E-mail")
        case .code: String(localized: "Confira seu e-mail")
        case .noCode: String(localized: "Este convite não pode ser aceito agora")
        case .stopped: String(localized: "Este convite não vale mais")
        }
    }

    private var detail: String? {
        switch desk.step {
        case .reading: nil
        case .one, .name: String(localized: "É assim que o time e os agentes vão falar com você.")
        case .confirm: "\(String(localized: "Vamos enviar um código para \(desk.codeTo ?? "") e confirmar que é você.")) \(Self.notYours)"
        case .email: String(localized: "Digite seu e-mail para receber um código e confirmar que é você.")
        case .code: desk.codeTo == nil ? sent : "\(sent) \(Self.notYours)"
        case .noCode: String(localized: "Ele pede um código por e-mail, e este servidor não está enviando e-mail. Peça outro convite a quem te chamou.")
        case .stopped:
            desk.several ? String(localized: "O link venceu, foi desligado ou já trouxe todas as pessoas que podia. Peça outro a quem te chamou.")
                : String(localized: "Ele já foi usado, passou de 7 dias ou foi cancelado. Peça um link novo a quem te chamou.")
        }
    }

    private var sent: String { String(localized: "Se \(desk.email) pode entrar aqui, um código de 6 dígitos está a caminho. Ele vale por 10 minutos.") }
    /// Whoever an invite made for an address isn't for needs one of their own.
    private static var notYours: String { String(localized: "Se esse endereço não for o seu, peça outro convite a quem te chamou.") }

    private var button: String {
        switch desk.step {
        case .reading where desk.problem != nil: String(localized: "Tentar de novo")
        case .reading, .one, .name: String(localized: "Entrar no time")
        case .confirm, .email: String(localized: "Receber código")
        case .code: String(localized: "Entrar")
        case .noCode, .stopped: String(localized: "Fechar")
        }
    }

    private var ready: Bool {
        switch desk.step {
        case .reading: desk.problem != nil
        case .one, .name: !filled(name).isEmpty
        case .email: !filled(email).isEmpty
        case .code: code.count == JoinDesk.codeLength
        case .confirm, .noCode, .stopped: true
        }
    }

    private func filled(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func go() {
        guard ready else { return }
        focus = nil
        switch desk.step {
        case .reading: Task { await desk.open() }
        case .one: enter { await desk.joinOne(name) }
        case .confirm: Task { await desk.confirm() }
        case .email: Task { await desk.sendCode(email) }
        case .code: enter { await desk.enter(code) }
        case .name: enter { await desk.join(name) }
        case .noCode, .stopped: dismiss()
        }
    }

    /// A key that came is this person's, even when they left the screen before it.
    private func enter(_ coming: @escaping @MainActor () async -> JoinDesk.CameIn?) {
        let about = about
        Task {
            guard let came = await coming() else { return }
            let s = servers.keep(origin: pairing.origin, key: came.key)
            if came.joined { OnboardingMemo.joined(s, about: about) }
            dismiss()
            joined(s)
        }
    }

    private var emailField: some View {
        BigField(placeholder: String(localized: "E-mail"), text: $email, focused: focus == .email)
            .focused($focus, equals: .email)
            .keyboardType(.emailAddress).textContentType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
            .submitLabel(.send).onSubmit(go)
            .disabled(desk.busy)
            .padding(.top, 18)
    }

    @ViewBuilder private var codeField: some View {
        BigField(placeholder: String(localized: "Os 6 dígitos do e-mail"), text: Binding(get: { code }, set: { code = JoinDesk.digits($0) }), focused: focus == .code)
            .focused($focus, equals: .code)
            .keyboardType(.numberPad).textContentType(.oneTimeCode).autocorrectionDisabled()
            .disabled(desk.busy)
            .accessibilityLabel("Código")
            .padding(.top, 18)
        VStack(spacing: 0) {
            // Drawn again when the server lets another one go.
            TimelineView(.explicit([desk.resendAt])) { _ in
                let may = desk.mayResend(.now)
                Button(may ? String(localized: "Enviar outro código") : String(localized: "Daqui a pouco dá para pedir outro")) { Task { await desk.resend() } }
                    .buttonStyle(QuietButtonStyle(color: Theme.text))
                    .disabled(!may || desk.busy)
            }
            if desk.codeTo == nil { startAgain }
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 10)
    }

    /// Back to where the code is asked for. One made for an address goes to no other.
    private var startAgain: some View {
        Button(desk.codeTo == nil ? String(localized: "Usar outro e-mail") : String(localized: "Pedir outro código")) { desk.change() }
            .buttonStyle(QuietButtonStyle(color: Theme.text))
            .disabled(desk.busy)
    }

    @ViewBuilder private var nameFields: some View {
        let width = other.isEmpty ? otherWidth : otherTyped
        BigField(placeholder: String(localized: "Seu nome"), text: $name, focused: focus == .name)
            .focused($focus, equals: .name)
            .textContentType(.name).autocorrectionDisabled().submitLabel(.join)
            .onSubmit(go)
            .padding(.top, 18)

        (Text("O que você faz no time?") + Text(verbatim: " ") + Text("(opcional)").fontWeight(.regular))
            .textStyle(.detail, .semibold).foregroundStyle(Theme.text2)
            .padding(.top, 22)
        OnboardingWrap(spacing: 8) {
            ForEach(Self.roles, id: \.self) { r in
                Chip(title: r, selected: role == r) {
                    role = role == r ? nil : r
                    if role != nil { other = ""; focus = nil }
                }
            }
            TextField("Outro…", text: $other)
                .textStyle(.detail, .semibold).foregroundStyle(Theme.text)
                .focused($focus, equals: .other)
                .submitLabel(.done)
                .padding(.horizontal, 16).frame(minWidth: 0, idealWidth: width, maxWidth: width, minHeight: 40)
                .background(other.isEmpty ? Theme.chip : Theme.panel, in: Capsule())
                .overlay(Capsule().strokeBorder(focus == .other || !other.isEmpty ? Theme.ink : .clear, lineWidth: 2))
                .onChange(of: other) { if !other.isEmpty { role = nil } }
                .animation(.spring(duration: 0.25), value: other.isEmpty)
        }
        .padding(.top, 10)
        if desk.step == .name { startAgain.frame(maxWidth: .infinity).padding(.top, 14) }
    }

    /// Who invited, to where, and what they come in as when the link says it: the dark card.
    private var invitation: some View {
        let owner = desk.owner
        let by = desk.over ? nil : desk.invited.map { $0.by ?? "" } ?? owner
        return VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 10) {
                if let by, !by.isEmpty {
                    // The invite tells their name and never their id, which is what picks a color: without one,
                    // the gray of someone unknown, and none that looks like theirs.
                    PersonFace(person: Person(id: "", name: by), size: 34)
                    Text("\(by) te chamou pro time").textStyle(.body).foregroundStyle(Theme.onInk.opacity(0.78))
                } else {
                    Image("ProductMark").resizable().scaledToFill().frame(width: 34, height: 34).clipShape(Circle()).accessibilityHidden(true)
                    Text(by == nil ? String(localized: "Convite pro time") : String(localized: "Você foi convidado pro time"))
                        .textStyle(.body).foregroundStyle(Theme.onInk.opacity(0.78))
                        .redacted(reason: owner == nil && desk.problem == nil ? .placeholder : [])
                }
            }
            // The invite tells only who owns it: "Tucano de Eduardo", and where it runs, smaller. The address
            // is never cut: its end says whose server it is.
            VStack(alignment: .leading, spacing: 4) {
                Text(owner.map { $0.isEmpty ? String(localized: "Um servidor") : String(localized: "Servidor de \($0)") } ?? pairing.name)
                    .titleStyle(.page).foregroundStyle(Theme.onInk)
                    .lines(owner == nil ? nil : 2, shrink: 0.55)
                if owner != nil { Text(pairing.name).textStyle(.detail).foregroundStyle(Theme.onInk.opacity(0.6)).fixedSize(horizontal: false, vertical: true) }
                if let joinsAs = desk.invited?.joinsAs {
                    Text(verbatim: joinsAs).textStyle(.body).foregroundStyle(Theme.onInk.opacity(0.78))
                        .fixedSize(horizontal: false, vertical: true).padding(.top, 6)
                }
            }
        }
        .padding(22)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.ink, in: RoundedRectangle(cornerRadius: 30, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private var about: String { (role ?? other).trimmingCharacters(in: .whitespacesAndNewlines) }
}

/// Who you are here: your name, what you do, and your picture. The owner's first time on a server
/// asks only for the first two, so the team and the agents know who they are.
struct NameSheet: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var known = false
    @State private var name = ""
    @State private var about = ""
    @State private var was: String? // what they do, as the sheet opened
    @State private var photo: PhotosPickerItem?
    @State private var busy = false
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            Form {
                if known {
                    Section {
                        HStack(spacing: 16) {
                            PersonFace(person: store.me, size: 72, alone: true)
                            VStack(alignment: .leading, spacing: 10) {
                                let choose = store.me?.picture == nil ? String(localized: "Escolher foto") : String(localized: "Trocar foto")
                                PhotosPicker(selection: $photo, matching: .images) { Text(choose) }
                                if store.me?.picture != nil {
                                    DangerButton("Tirar foto") { save { try await store.setMyPicture(nil) } }
                                }
                            }
                            .buttonStyle(.borderless)
                        }
                    }
                }
                Section {
                    TextField("Seu nome", text: $name).textContentType(.name)
                        .onChange(of: name) { before, now in name = limited(before, now, max: 60, saved: store.me?.name ?? "") }
                    TextField("O que você faz (opcional)", text: $about, axis: .vertical)
                        .onChange(of: about) { before, now in about = limited(before, now, max: 200, saved: was ?? "") }
                } footer: {
                    Text("É como as pessoas e os agentes vão te chamar. \"O que você faz\" ajuda os agentes a saber quando perguntar pra você.")
                }
                if let problem { Section { Text(problem).foregroundStyle(Theme.danger) } }
            }
            .disabled(busy)
            .sheetTitle(known ? String(localized: "Seu perfil") : String(localized: "Como te chamam?"))
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(known ? String(localized: "Cancelar") : String(localized: "Agora não")) { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Salvar") {
                        save {
                            let said = trimmed(about)
                            // Only what changed: what they do stays as it is on the server.
                            try await store.setMyName(trimmed(name), about: said == trimmed(was ?? "") ? nil : said)
                            dismiss()
                        }
                    }
                    .fontWeight(.semibold).disabled(busy || trimmed(name).isEmpty)
                }
            }
            .onChange(of: photo) {
                guard let photo else { return }
                self.photo = nil
                save {
                    guard let data = try? await photo.loadTransferable(type: Data.self), let picture = await ProfilePicture.square(data) else {
                        problem = String(localized: "Não consegui usar essa foto. Tente outra.")
                        return
                    }
                    try await store.setMyPicture(picture)
                }
            }
            .interactiveDismissDisabled(busy)
        }
        .tint(Theme.tint)
        .presentationDetents([.medium, .large])
        .onAppear {
            guard was == nil else { return }
            known = !store.needsName && store.me?.name.isEmpty == false
            name = store.me?.name ?? ""
            about = store.me?.about ?? ""
            was = about
        }
    }

    private func trimmed(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// One at a time: a second tap doesn't send it again.
    private func save(_ what: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true
        problem = nil
        Task {
            defer { busy = false }
            do { try await what() } catch { problem = error.localizedDescription }
        }
    }
}
