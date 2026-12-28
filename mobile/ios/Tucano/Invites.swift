import SwiftUI
import TucanoCore
import UIKit
import UniformTypeIdentifiers
import CoreImage.CIFilterBuiltins

// Inviting someone, and the invites no one used yet, as the page does it
// (src/renderer/src/components/PeopleRoles.tsx). The rules are in TucanoCore's Invites.swift.

extension Refusal: CodedFailure {}

extension Store: ComputerLine {}
extension Store: InviteLine {
    /// Whether someone may start an invite, before the server says their rights: a known administrator, never a guess.
    var startsInvites: Bool { me?.isAdmin == true && serves("invitePerson") }
}

extension View {
    /// Asks what this person may do about invites, again at each news of the people or the invites.
    func inviteAccess(_ access: InviteAccess, _ store: Store) -> some View { modifier(InviteAccessReader(access: access, store: store)) }

    /// Reads what became of the link for several people, again at each news of the people or the invites. A server without it is asked nothing.
    fileprivate func sharedInvite(_ shared: SharedInviteDesk, _ store: Store, _ rights: InviteRights?) -> some View {
        modifier(SharedInviteReader(shared: shared, store: store, rights: rights))
    }

    /// Signed out, nothing of the invites stays on screen.
    fileprivate func closedOut(_ store: Store, _ close: @escaping () -> Void) -> some View {
        onChange(of: store.phase) { if $1 == .signedOut { close() } }
    }
}

private struct InviteAccessReader: ViewModifier {
    let access: InviteAccess
    let store: Store

    /// A permission given by a role changes no one in the list: the news of the people counts, not the people.
    private struct Moment: Equatable { let people: Int; let invites: Int }

    func body(content: Content) -> some View {
        content
            .task(id: Moment(people: store.peopleRevision, invites: store.invitesRevision)) { await access.read(store) }
            .closedOut(store) { access.close() }
    }
}

private struct SharedInviteReader: ViewModifier {
    let shared: SharedInviteDesk
    let store: Store
    let rights: InviteRights?

    private struct Moment: Equatable { let people: Int; let invites: Int; let asks: Bool }

    func body(content: Content) -> some View {
        let asks = rights?.shares == true && store.serves("sharedInvite")
        content
            .onChange(of: rights, initial: true) { shared.follow($1) }
            .task(id: Moment(people: store.peopleRevision, invites: store.invitesRevision, asks: asks)) { if asks { await shared.read() } }
            .closedOut(store) { shared.close() }
    }
}

private func roleName(_ r: InviteRole) -> String { r == .admin ? String(localized: "Admin") : String(localized: "Membro") }

private func said(_ s: InviteSummary) -> String {
    var parts = [roleName(s.role), s.about]
    switch s.sees {
    case .all: parts.append(String(localized: "Todos os agentes e canais abertos"))
    case .picked: parts.append(String(localized: "vê só o que você escolheu"))
    case nil: break
    }
    if !s.teams.isEmpty { parts.append(String(localized: "Equipes: \(s.teams.joined(separator: ", "))")) }
    return parts.filter { !$0.isEmpty }.joined(separator: " · ")
}

/// Cancelled or turned off, with no way to know if it went.
private var doubt: String { String(localized: "Não deu para saber se deu certo. Confira a lista antes de tentar de novo.") }

/// A text that may have an e-mail address, which goes to another line before its @ or a dot. The places to break are
/// only drawn: VoiceOver reads the text as it is, and nothing here lets it be selected and copied.
private struct AddressText: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View { Text(verbatim: AddressBreaks.drawn(text)).accessibilityLabel(Text(verbatim: text)) }
}

private func title(_ i: OpenInvite) -> String {
    (i.name ?? "").trimmed.ifEmpty(i.role == .admin ? String(localized: "Convite de admin") : String(localized: "Convite de membro"))
}

private func moment(_ ms: Double) -> String { Date(timeIntervalSince1970: ms / 1000).formatted(.dateTime.day().month(.abbreviated).hour().minute().locale(Spoken.shared.locale)) }

/// A button of a row, for a screen reader: every row has the same ones.
private func spoken(_ action: String, _ i: OpenInvite) -> String {
    "\(action): \(i.whom ?? "\(title(i)), \(String(localized: "criado em \(moment(i.createdAt))"))")"
}

/// The server's no in its words; anything else, an answer that can't be read.
private func words(_ e: any Error, unread: String = String(localized: "O servidor não devolveu o convite.")) -> String { (e as? Refusal)?.why ?? unread }

/// Whom an invite is for, what they do and see; made, its link to send. The form waits for a live
/// snapshot and for the rights the server says: on a guess, an administrator's invite would go
/// without what the person sees, and open everything.
struct InviteMaker: View {
    private let several: Bool // it opens on the link for several people
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var access = InviteAccess()
    @State private var opened: InviteRights?

    init(several: Bool = false) { self.several = several }

    private var form: InviteAccess.Form { access.form(store.me, loaded: store.loaded) }

    var body: some View {
        Group {
            if let opened { InviteForm(store: store, opened: opened, now: access.rights(store.me), several: several) } else { waiting }
        }
        .tint(Theme.accent)
        .presentationDetents([.large])
        .inviteAccess(access, store)
        .onChange(of: form, initial: true) { if opened == nil, case .open(let rights) = form { opened = rights } }
        .closedOut(store) { dismiss() }
    }

    private var waiting: some View {
        NavigationStack {
            Group {
                if form == .refused {
                    Text("Você não pode convidar pessoas agora.").textStyle(.body).foregroundStyle(Theme.text2).multilineTextAlignment(.center)
                } else if form == .lost {
                    LoadFailed { Task { await access.read(store) } }
                } else {
                    Text("Carregando…").textStyle(.body).foregroundStyle(Theme.text3)
                }
            }
            .padding(24).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top).background(Theme.bg)
            .navigationTitle("Convidar alguém").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { dismiss() } } }
        }
    }
}

private struct InviteForm: View {
    let store: Store
    let opened: InviteRights // as it opened: they say what the form asks
    let now: InviteRights? // as they are: nothing goes on others
    @Environment(\.dismiss) private var dismiss
    @State private var desk: InviteDesk
    @State private var shared: SharedInviteDesk
    @State private var many: Bool // a link for several people, instead of an invite for one
    @State private var draft = InviteDraft()
    @State private var teams: [InviteTeam] = []
    @State private var teamsLost = false
    @State private var tries = 0
    @State private var emailError: String? // the server's no about the address

    init(store: Store, opened: InviteRights, now: InviteRights?, several: Bool) {
        self.store = store
        self.opened = opened
        self.now = now
        _desk = State(initialValue: InviteDesk(store, origin: store.server.origin))
        _shared = State(initialValue: SharedInviteDesk(store, origin: store.server.origin))
        _many = State(initialValue: several)
    }

    var body: some View {
        Group {
            switch many ? shared.face : desk.face {
            case .form: form
            case .link(let made): InviteReady(ready: made, several: many)
            case .waiting: aside(Text("Carregando…").foregroundStyle(Theme.text3))
            case .taken: aside(Text("O que você pode fazer aqui mudou. Feche e abra o formulário de novo.").foregroundStyle(Theme.danger))
            }
        }
        .onChange(of: now, initial: true) { _, rights in desk.follow(rights) }
        .closedOut(store) { desk.close() }
        .sharedInvite(shared, store, now)
        .task(id: tries) {
            guard store.serves("teams") else { return }
            teamsLost = false
            do {
                teams = try await store.request("teams", as: [InviteTeam].self).filter(\.offered)
            } catch {
                if !Task.isCancelled { teamsLost = true }
            }
        }
    }

    /// Neither the form nor its link: why.
    private func aside(_ why: some View) -> some View {
        NavigationStack {
            why.textStyle(.body).multilineTextAlignment(.center)
                .padding(24).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top).background(Theme.bg)
                .navigationTitle("Convidar alguém").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Fechar") { dismiss() } } }
        }
    }

    private var here: InviteChoices { InviteChoices(agents: store.agents, conversations: store.conversations, teams: teams, asksEmail: store.serves("myEmail")) }

    private var form: some View {
        let draft = many ? self.draft.forSeveral : self.draft
        let member = draft.role == .member
        let scoped = draft.asksAccess(opened)
        let one = many ? nil : desk.blocked(draft, opened: opened, now: now, here: here)
        let several = many ? shared.blocked(draft, opened: opened, now: now, here: here) : nil
        let link = shared.state?.link
        let busy = desk.sending || shared.sending
        return NavigationStack {
            Form {
                if many || (shared.state?.available == true && store.serves("createSharedInvite")) { kinds }
                if many { notes(link, several) } else if desk.unsure { doubt }
                if one == .rights || several == .rights { warning("O que você pode fazer aqui mudou. Feche e abra o formulário de novo.") }
                if !many, store.serves("myEmail") {
                    Section {
                        field("E-mail", \.email, limit: InviteLimits.email)
                            .keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                            .onChange(of: draft.email) { emailError = nil }
                        if let emailError { Text(verbatim: emailError).font(.footnote).foregroundStyle(Theme.danger) }
                    } footer: { Text("Com ele, a pessoa também pode entrar com um código enviado a esse e-mail.") }
                }
                if !many {
                    Section {
                        ForEach(opened.roles, id: \.self) { r in
                            choiceCard(roleName(r), detail: r == .admin ? String(localized: "Gerencia membros e papéis. Só o dono pode convidar administradores.") : String(localized: "Conversa e pede"),
                                       on: draft.role == r) { self.draft.role = r }
                        }
                        .cardRows()
                    } header: { Text("Entra como") }
                    Section {
                        field("Nome", \.name, limit: InviteLimits.name).textInputAutocapitalization(.words)
                        field("O que a pessoa faz", \.about, limit: InviteLimits.about)
                    } footer: { Text("A pessoa confirma o nome ao entrar.") }
                }
                if scoped { access(here, stale: one == .choices || several == .choices) }
                if member && !scoped { Section { Text("A pessoa vai ver todos os agentes e canais abertos.").font(.footnote).foregroundStyle(Theme.text2) } }
                if member && !teams.isEmpty {
                    Section {
                        ForEach(teams) { t in Toggle(isOn: picked(\.teams, t.id)) { Text(verbatim: t.name) } }
                    } header: { Text("Equipes") } footer: {
                        if !scoped || draft.seesAll {
                            Text("A pessoa já entra nessas equipes. Como vai ver tudo, elas não mudam o que ela vê.")
                        } else {
                            Text("A pessoa já entra nessas equipes e vê também o que elas dão.")
                        }
                    }
                }
                if member && teamsLost { Section { LoadFailed { tries += 1 } } }
            }
            .disabled(busy)
            .scrollContentBackground(.hidden).background(Theme.bg)
            .navigationTitle("Convidar alguém").navigationBarTitleDisplayMode(.inline)
            .discardGuard(dirty: self.draft.dirty, busy: busy)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    if many {
                        SavingButton("Criar link", busy: busy, disabled: several != nil) { makeShared(replacing: link) }
                    } else {
                        SavingButton("Criar", busy: busy, disabled: one != nil || desk.unsure) { make() }
                    }
                }
            }
        }
    }

    private func warning(_ text: LocalizedStringKey) -> some View {
        Section { Text(text).font(.footnote).foregroundStyle(Theme.danger) }
    }

    /// Whom to bring: one person, or several by a link.
    private var kinds: some View {
        Section {
            choiceCard(String(localized: "Uma pessoa"), detail: String(localized: "Serve para uma pessoa só. Quem tiver o link pode usar."), on: !many) { many = false }
                .cardRows()
            choiceCard(String(localized: "Link para várias pessoas"), detail: String(localized: "Cada pessoa confirma o próprio e-mail e entra como membro."), on: many) { many = true }
                .cardRows()
        } header: { Text("Quem você quer chamar") }
    }

    /// What a link for several people does, before it is made: whom it lets in, and the one it takes the place of.
    @ViewBuilder private func notes(_ link: SharedInvite?, _ blocked: SharedInviteDesk.Block?) -> some View {
        Section {
            Text("Quem tiver este link entra no servidor. Mande só para quem deve estar aqui.").textStyle(.detail).foregroundStyle(Theme.text)
            if shared.unsure { Text(verbatim: Self.sharedDoubt).textStyle(.detail).foregroundStyle(Theme.danger) }
            if let link {
                Text("O link que está valendo para de funcionar assim que você criar este. Quem já entrou continua.").textStyle(.detail).foregroundStyle(Theme.text2)
                Text(sharedLine(link, store)).textStyle(.note).foregroundStyle(Theme.text3)
            }
            if blocked == .mail { Text(verbatim: needsMail).font(.footnote).foregroundStyle(Theme.danger) }
            if shared.lost {
                LoadFailed { Task { await shared.read() } }
            } else if blocked == .unread {
                Text("Carregando…").textStyle(.detail).foregroundStyle(Theme.text3)
            }
        }
    }

    private static var sharedDoubt: String { String(localized: "A resposta não chegou, e o link pode ter sido criado. Ele não aparece de novo: crie outro para substituir.") }

    /// The answer never came: what is open now, to look at before another one goes.
    private var doubt: some View {
        Section {
            Text("A resposta não chegou, e o convite pode ter sido criado.").textStyle(.body, .semibold)
            Text("Confira os convites abertos. Se ele já estiver aqui, feche e gere outro link em Pessoas.").font(.footnote).foregroundStyle(Theme.text2)
            ForEach((desk.list ?? []).prefix(5)) { i in
                AddressText([title(i), i.about.trimmed, String(localized: "criado em \(moment(i.createdAt))")].filter { !$0.isEmpty }.joined(separator: " · ")).textStyle(.detail)
            }
            if desk.list?.isEmpty == true { Text("Nenhum convite pendente.").textStyle(.detail).foregroundStyle(Theme.text3) }
            if desk.lost { LoadFailed { Task { await desk.read() } } } else { Button("Não está aqui, tentar de novo") { desk.checked() } }
        }
    }

    @ViewBuilder private func access(_ here: InviteChoices, stale: Bool) -> some View {
        let teamGives = teams.contains { $0.gives && draft.teams.contains($0.id) }
        let nothing = !draft.seesAll && (draft.agents + draft.channels).isEmpty && !teamGives
        Section {
            Toggle("Todos os agentes e canais abertos", isOn: $draft.seesAll)
        } header: { Text("O que a pessoa vê") } footer: {
            VStack(alignment: .leading, spacing: 4) {
                Text("Os canais fechados continuam restritos aos participantes.")
                if nothing { Text("Sem seleção, o membro fica sem acesso a agentes e canais abertos.") }
            }
        }
        if stale {
            warning("A lista de agentes ou canais mudou. Abra o formulário de novo para revisar o acesso.")
        }
        if !draft.seesAll {
            if !here.channels.isEmpty {
                Section("Canais") { ForEach(here.channels) { c in Toggle(isOn: picked(\.channels, c.id)) { Text(verbatim: "#\(c.name)") } } }
            }
            if !here.agents.isEmpty {
                Section("Agentes") { ForEach(here.agents) { a in Toggle(isOn: picked(\.agents, a.id)) { Text(verbatim: a.name) } } }
            }
        }
    }

    private func field(_ title: LocalizedStringKey, _ key: WritableKeyPath<InviteDraft, String>, limit: Int) -> some View {
        TextField(title, text: Binding(get: { draft[keyPath: key] }, set: { draft[keyPath: key] = String($0.prefix(limit)) }))
    }

    private func picked(_ kind: WritableKeyPath<InviteDraft, [String]>, _ id: String) -> Binding<Bool> {
        Binding(get: { draft[keyPath: kind].contains(id) }, set: { if $0 != draft[keyPath: kind].contains(id) { draft.flip(kind, id) } })
    }

    private func choiceCard(_ title: String, detail: String, on: Bool, pick: @escaping () -> Void) -> some View {
        Button {
            guard !on else { return }
            UISelectionFeedbackGenerator().selectionChanged()
            pick()
        } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).textStyle(.body, .bold).foregroundStyle(on ? Theme.onInk : Theme.text)
                Text(detail).textStyle(.label).foregroundStyle(on ? Theme.onInk.opacity(0.75) : Theme.text2).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 14).padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
            .background(on ? Theme.ink : Theme.sunk, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func make() {
        emailError = nil
        Task {
            do {
                guard try await desk.make(draft, opened: opened, now: now, here: here) != nil else { return }
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            } catch {
                if aboutEmail(error) { emailError = words(error) } else { store.problem = words(error) }
            }
        }
    }

    /// `link`: the one on screen, the only one this takes the place of.
    private func makeShared(replacing link: SharedInvite?) {
        Task {
            do {
                if try await shared.make(draft, opened: opened, now: now, here: here, seen: link) != nil {
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
                } else if shared.unsure {
                    AccessibilityNotification.Announcement(Self.sharedDoubt).post()
                }
            } catch { store.problem = words(error) }
        }
    }
}

private extension View {
    /// Cards as the rows of a form, with nothing of the row around them.
    func cardRows() -> some View {
        listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0)).listRowBackground(Color.clear).listRowSeparator(.hidden)
    }
}

private var needsMail: String { String(localized: "Para criar um link para várias pessoas, este servidor precisa enviar e-mail: é assim que cada uma confirma quem é.") }

private func day(_ ms: Double) -> String { Date(timeIntervalSince1970: ms / 1000).formatted(.dateTime.day().month(.abbreviated).locale(Spoken.shared.locale)) }

/// Who made it, until when, how many came in, and what they get: as the server kept it.
@MainActor private func sharedLine(_ link: SharedInvite, _ store: Store) -> String {
    var parts: [String] = []
    if let by = store.person(link.createdBy)?.name { parts.append(String(localized: "por \(by)")) }
    parts.append(link.status == .expired ? String(localized: "venceu em \(day(link.expiresAt))") : String(localized: "vale até \(day(link.expiresAt))"))
    parts.append(String(localized: "\(String(link.joined)) de \(String(SharedInvite.most)) entraram"))
    if link.picked { parts.append(String(localized: "vê só o que você escolheu")) }
    if !link.teams.isEmpty { parts.append(String(localized: "Equipes: \(link.teams.joined(separator: ", "))")) }
    return parts.joined(separator: " · ")
}

private extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

struct LoadFailed: View {
    let retry: () -> Void
    var body: some View {
        VStack(spacing: 2) {
            Text("Não deu pra carregar agora.").textStyle(.note).foregroundStyle(Theme.danger)
            Button("Tentar de novo", action: retry).buttonStyle(QuietButtonStyle(color: Theme.actionText))
        }
        .frame(maxWidth: .infinity)
    }
}

/// An invite ready to send: its link, good for a week, once or for `several`, or a QR code for someone right there.
private struct InviteReady: View {
    let ready: MadeInvite
    let several: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var copied = false
    @State private var expires = false // copied at least once: it says for how long until the sheet closes

    init(ready: MadeInvite, several: Bool = false) {
        self.ready = ready
        self.several = several
    }

    private var heading: String {
        if several { return String(localized: "Link pronto") }
        return ready.name.isEmpty ? String(localized: "Convite pronto") : String(localized: "Convite pra \(ready.name) pronto")
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Spacer()
                    Button("Fechar") { dismiss() }
                        .textStyle(.message, .semibold).foregroundStyle(Theme.text2)
                        .frame(minWidth: 44, minHeight: 44)
                }
                Text(heading)
                    .titleStyle(.page).foregroundStyle(Theme.text).padding(.top, 4)
                Text(said(ready.summary))
                    .textStyle(.body).foregroundStyle(Theme.text2).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 6)
                if let mail = ready.mail {
                    Text(mail == .failed
                        ? String(localized: "Foram muitos convites por e-mail em pouco tempo, e este não foi enviado para \(ready.email). Mande você o link.")
                        : String(localized: "O convite também vai por e-mail para \(ready.email). Se não der para confirmar o envio, a lista de convites avisa."))
                        .textStyle(.body).foregroundStyle(mail == .failed ? Theme.danger : Theme.text2).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 8)
                }
                SideOrStack(spacing: 16, stacked: 16) {
                    if let qr = QRCode.image(for: ready.link.absoluteString) {
                        Image(uiImage: qr).interpolation(.none).resizable().scaledToFit()
                            .padding(6)
                            .background(Color(hex: 0xFFFDF9), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .accessibilityLabel("QR code do convite")
                            .frame(width: 112, height: 112)
                    }
                    Text("Do lado? Peça pra pessoa apontar a câmera do celular aqui.")
                        .textStyle(.detail).foregroundStyle(Theme.text2).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
                    SideOnly { Spacer(minLength: 0) }
                }
                .card()
                .padding(.top, 18)
                Text(several ? String(localized: "Vale 7 dias, para até \(String(SharedInvite.most)) pessoas. Copie agora: ele não aparece de novo.") : String(localized: "O link só aparece agora. Se perder, gere outro em Pessoas."))
                    .textStyle(.note).foregroundStyle(Theme.text3).padding(.top, 12)
            }
            .padding(.horizontal, 22).padding(.top, 6).padding(.bottom, 16)
        }
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 4) {
                ShareLink(item: ready.link, message: Text(several ? String(localized: "Entre no nosso time em \(BrandNames.shared.name) por este link (vale por 7 dias)") : String(localized: "Entre no nosso time em \(BrandNames.shared.name) por este link (vale uma vez, por 7 dias)"))) {
                    Label("Mandar o convite", systemImage: "square.and.arrow.up")
                }
                .buttonStyle(.big)
                Button(copied ? String(localized: "Link copiado") : String(localized: "Copiar o link")) {
                    // The link lets someone in: it leaves the clipboard on its own.
                    UIPasteboard.general.setItems([[UTType.url.identifier: ready.link, UTType.utf8PlainText.identifier: ready.link.absoluteString]],
                                                  options: [.expirationDate: Date(timeIntervalSinceNow: InviteLimits.copied)])
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
                    withAnimation { copied = true }
                    Task { try? await Task.sleep(nanoseconds: 2_000_000_000); withAnimation { copied = false } }
                    var lasts = AttributedString(lasting)
                    lasts.accessibilitySpeechAnnouncementPriority = .high // the button's new words don't cut it
                    withAnimation { expires = true }
                    AccessibilityNotification.Announcement(lasts).post()
                }
                .buttonStyle(QuietButtonStyle(color: Theme.text))
                if expires {
                    Text(lasting).textStyle(.note).foregroundStyle(Theme.text2)
                        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                }
                Text(several ? String(localized: "Quem tiver este link entra no servidor. Mande só para quem deve estar aqui.") : String(localized: "Vale por 7 dias, pra uma pessoa."))
                    .textStyle(.note).foregroundStyle(Theme.text3).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 22).padding(.top, 8).padding(.bottom, 6)
            .background(Theme.bg)
        }
        .background(Theme.bg.ignoresSafeArea())
        .tint(Theme.accent)
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .presentationCornerRadius(34)
    }

    private var lasting: String { String(localized: "O link copiado fica \(InviteLimits.copiedMinutes) minutos na área de transferência.") }
}

/// The link that lets several people in: who made it, until when, how many came in, and turning it off. Never its code.
struct SharedInviteCard: View {
    let store: Store
    let rights: InviteRights
    @State private var shared: SharedInviteDesk
    @State private var making = false
    @State private var turningOff: SharedInvite?

    init(store: Store, rights: InviteRights) {
        self.store = store
        self.rights = rights
        _shared = State(initialValue: SharedInviteDesk(store, origin: store.server.origin))
    }

    /// There is something to say: a link, why it stopped, or why there can be none.
    private var says: Bool {
        guard let state = shared.state else { return shared.lost }
        return !state.available || state.link != nil || state.ended != nil || shared.lost
    }

    /// Another by now: the question was about the one that was there.
    private var asking: Binding<Bool> {
        Binding(get: { turningOff != nil && turningOff?.id == shared.state?.link?.id }, set: { if !$0 { turningOff = nil } })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if says {
                GroupLabel(text: String(localized: "Link para várias pessoas")).padding(.top, 14)
                VStack(alignment: .leading, spacing: 10) {
                    if shared.state?.available == false { Text(verbatim: needsMail).textStyle(.detail).foregroundStyle(Theme.text2) }
                    if let link = shared.state?.link { row(link) }
                    if let ended = shared.state?.ended { Text(stopped(ended)).textStyle(.detail).foregroundStyle(Theme.text2) }
                    if shared.lost { LoadFailed { Task { await shared.read() } } }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .card()
            }
        }
        .sharedInvite(shared, store, rights)
        .closedOut(store) { making = false; turningOff = nil }
        .confirmationDialog("Desligar o link para várias pessoas?", isPresented: asking, titleVisibility: .visible, presenting: turningOff) { link in
            Button("Desligar link", role: .destructive) { turnOff(link) }
            Button("Voltar", role: .cancel) {}
        } message: { _ in
            Text("Ele para de funcionar na hora, até para quem já abriu a página e ainda não confirmou. Quem já entrou continua.")
        }
        .sheet(isPresented: $making) { InviteMaker(several: true) }
    }

    @ViewBuilder private func row(_ link: SharedInvite) -> some View {
        Pill(text: status(link.status), color: link.status == .open ? Theme.text2 : Theme.warn)
        Text(sharedLine(link, store)).textStyle(.note).foregroundStyle(Theme.text3)
        if link.status == .stale {
            Text("Algo que este link liberava não existe mais, então ninguém entra por ele. Gere outro.").textStyle(.note).foregroundStyle(Theme.text2)
        }
        Group {
            if rights.issues, shared.state?.available == true, store.serves("createSharedInvite") {
                Button("Gerar outro link") { making = true }
                    .buttonStyle(SoftButtonStyle())
                    .accessibilityLabel("\(String(localized: "Gerar outro link")): \(String(localized: "Link para várias pessoas"))")
            }
            if store.serves("closeSharedInvite") {
                Button("Desligar link") { turningOff = link }.buttonStyle(SoftButtonStyle(text: Theme.danger))
            }
        }
        .disabled(shared.closing).opacity(shared.closing ? 0.5 : 1)
    }

    private func status(_ s: SharedInvite.Status) -> String {
        switch s {
        case .open: String(localized: "Valendo")
        case .full: String(localized: "Completo")
        case .expired: String(localized: "Vencido")
        case .stale: String(localized: "Parado")
        }
    }

    private func stopped(_ why: SharedInviteState.Stop) -> String {
        switch why {
        case .maker: String(localized: "O link para várias pessoas foi desligado porque quem o criou não pode mais convidar.")
        case .personGone: String(localized: "O link para várias pessoas foi desligado porque alguém saiu, foi suspenso ou foi removido, e podia ter o link.")
        case .restored: String(localized: "O link para várias pessoas foi desligado porque o servidor voltou de uma cópia.")
        }
    }

    private func turnOff(_ link: SharedInvite) {
        Task {
            do {
                if try await shared.turnOff(link) == .unsure { store.problem = doubt }
            } catch { store.problem = words(error, unread: String(localized: "Não deu pra carregar agora.")) }
        }
    }
}

/// The invites no one used yet: another link for one, or taking it back. Never their codes.
struct InvitesCard: View {
    let store: Store
    let rights: InviteRights
    @State private var desk: InviteDesk
    @State private var canceling: OpenInvite?
    @State private var ready: MadeInvite? // the one on screen: the next waits for its sheet to be gone
    @State private var shown: UUID? // its id, for when the sheet is gone

    init(store: Store, rights: InviteRights) {
        self.store = store
        self.rights = rights
        _desk = State(initialValue: InviteDesk(store, origin: store.server.origin))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            GroupLabel(text: String(localized: "Convites")).padding(.top, 14)
            VStack(alignment: .leading, spacing: 14) {
                if let list = desk.list {
                    if list.isEmpty { Text("Nenhum convite pendente.").textStyle(.body).foregroundStyle(Theme.text3) }
                    ForEach(list) { row($0) }
                } else if !desk.lost {
                    Text("Carregando…").textStyle(.body).foregroundStyle(Theme.text3)
                }
                if desk.lost { LoadFailed { Task { await desk.read() } } }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .card()
        }
        .task(id: store.invitesRevision) { await desk.read() }
        .closedOut(store) { desk.close(); canceling = nil }
        .onChange(of: rights, initial: true) { _, now in desk.follow(now) }
        .onChange(of: desk.link?.id) { show(desk.sheet(showing: ready)) }
        .confirmationDialog(canceling?.whom.map { String(localized: "Cancelar o convite pra \($0)?") } ?? String(localized: "Cancelar este convite?"),
                            isPresented: Binding(get: { canceling != nil }, set: { if !$0 { canceling = nil } }), titleVisibility: .visible, presenting: canceling) { i in
            Button("Cancelar convite", role: .destructive) { cancel(i) }
            Button("Voltar", role: .cancel) {}
        } message: { _ in
            Text("O link para de funcionar. Dá pra convidar de novo quando quiser.")
        }
        .sheet(item: $ready, onDismiss: { if let shown { desk.sent(shown) }; show(desk.sheet(showing: nil)) }) { made in
            InviteReady(ready: desk.ready.first { $0.id == made.id } ?? made)
        }
    }

    private func show(_ made: MadeInvite?) {
        ready = made
        if let made { shown = made.id }
    }

    /// The marks go together below a title that leaves no room for them.
    private func heading(_ i: OpenInvite) -> some View {
        let name = AddressText([title(i), i.about.trimmed].filter { !$0.isEmpty }.joined(separator: " · ")).textStyle(.body, .semibold).foregroundStyle(Theme.text)
        let marks = ForEach(i.marks, id: \.self) { Pill(text: mark($0), color: Theme.warn) }
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { name; Spacer(minLength: 4); marks }
            VStack(alignment: .leading, spacing: 8) {
                name
                if !i.marks.isEmpty {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 8) { marks }
                        VStack(alignment: .leading, spacing: 8) { marks }
                    }
                }
            }
        }
    }

    private func row(_ i: OpenInvite) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            heading(i)
            AddressText(line(i)).textStyle(.note).foregroundStyle(Theme.text3)
            if rights.handles(i) {
                Group {
                    if renews(i) {
                        Button("Gerar outro link") { renew(i) }
                            .buttonStyle(SoftButtonStyle())
                            .accessibilityLabel(spoken(String(localized: "Gerar outro link"), i))
                    }
                    if store.serves("revokeInvite") {
                        Button("Cancelar convite") { canceling = i }
                            .buttonStyle(SoftButtonStyle(text: Theme.danger))
                            .accessibilityLabel(spoken(String(localized: "Cancelar convite"), i))
                    }
                }
                .disabled(desk.holds(i.id)).opacity(desk.holds(i.id) ? 0.5 : 1)
            }
        }
    }

    /// The button to make another link is there.
    private func renews(_ i: OpenInvite) -> Bool { rights.renews(i) && store.serves("renewInvite") }

    private func mark(_ mark: InviteMark) -> String {
        switch mark {
        case .expired: String(localized: "Vencido")
        case .needsAnother: String(localized: "Precisa de outro link")
        case .mailFailed: String(localized: "Envio não confirmado")
        }
    }

    private func line(_ i: OpenInvite) -> String {
        var parts = [roleName(i.role)]
        if let email = i.email { parts.append(email) }
        parts.append(String(localized: "criado em \(day(i.createdAt))"))
        if !i.expired { parts.append(String(localized: "vale até \(day(i.expiresAt))")) }
        if let by = store.person(i.createdBy)?.name { parts.append(String(localized: "por \(by)")) }
        if !i.teams.isEmpty { parts.append(String(localized: "Equipes: \(i.teams.joined(separator: ", "))")) }
        switch i.note(renews: renews(i)) {
        case .makeAnother: parts.append(String(localized: "Este link pede um código por e-mail, e este servidor não está enviando e-mail. Gere outro link"))
        case .needsAnother: parts.append(String(localized: "Este link pede um código por e-mail, e este servidor não está enviando e-mail"))
        case .mail(.sent): parts.append(String(localized: "E-mail enviado"))
        case .mail(.waiting): parts.append(String(localized: "Enviando o e-mail"))
        case .mail(.failed): parts.append(String(localized: "Não conseguimos confirmar o envio do e-mail"))
        case nil: break
        }
        return parts.joined(separator: " · ")
    }

    private func renew(_ i: OpenInvite) {
        Task { do { _ = try await desk.renew(i) } catch { store.problem = words(error) } }
    }

    private func cancel(_ i: OpenInvite) {
        Task {
            do {
                switch try await desk.revoke(i) {
                case .gone: store.problem = String(localized: "Nada foi cancelado: este convite já não está aberto. Se alguém gerou outro link pra ele, cancele o novo na lista.")
                case .closed: store.problem = String(localized: "Este convite já não está aberto. Se alguém gerou outro link pra ele, o novo está na lista.")
                case .unsure: store.problem = doubt
                case .joined(let names): store.problem = String(localized: "Este convite já não está aberto. Quem entrou depois que você pediu para cancelar: \(names.joined(separator: ", ")).")
                case .done, nil: break
                }
            } catch { store.problem = words(error, unread: String(localized: "Não deu pra carregar agora.")) }
        }
    }
}

/// A QR code, drawn sharp: ink modules on the paper, so a camera reads it in dark mode too.
private enum QRCode {
    static func image(for text: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        let color = CIFilter.falseColor()
        color.inputImage = filter.outputImage
        color.color0 = CIColor(red: 0x1D / 255, green: 0x1A / 255, blue: 0x16 / 255)
        color.color1 = CIColor(red: 1, green: 0xFD / 255, blue: 0xF9 / 255)
        guard let out = color.outputImage?.transformed(by: CGAffineTransform(scaleX: 10, y: 10)),
              let cg = CIContext().createCGImage(out, from: out.extent) else { return nil }
        return UIImage(cgImage: cg)
    }
}
