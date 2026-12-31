import SwiftUI
import TucanoCore
import UIKit

/// Connects a service: which one, what it asks for, and its own page when it wants a sign-in there. With `again`,
/// signs in again to one that is connected. What is typed goes up and nowhere else, and leaves with the sheet.
struct ServiceSheet: View {
    let again: Connection?
    let edit: Connection?
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var service: ServiceForm
    @State private var opening = PageOpening()
    @State private var failed: String?
    @State private var now = Date()

    init(again: Connection? = nil, edit: Connection? = nil) {
        self.again = again
        self.edit = edit
        _service = State(initialValue: ServiceForm(edit.map(ServiceTarget.edit) ?? again.map { .again($0, ServiceCatalog.shared.entry($0.catalog)) }))
    }

    private var busy: Bool { store.changingConnection(edit?.id ?? again?.id ?? "") }
    private var move: String? { edit?.changedOrigin(service.typed) }
    private var confirmed: Bool { move == nil || service.typed["confirmedOrigin"] == move }
    private var wait: WaitedSignIn.Wait? { service.waited?.wait(now: now, signedIn: store.connections?.signedIn ?? [], turnedDown: store.connections?.refused ?? [], refused: store.refusedSignIn) }
    private var error: String? { failed ?? (service.missingApp ? String(localized: "Preencha o Client ID do aplicativo para continuar.") : nil) }

    var body: some View {
        NavigationStack {
            Group {
                if let waited = service.waited, let wait {
                    Form {
                        WholeTitle()
                        SignInStep(page: waited.page, wait: wait, unopened: service.unopened, open: { page in Task { await show(page) } }) { start(service.target) }
                        // What else went wrong meanwhile: the app's own banner is under the sheet.
                        if wait == .waiting, let problem = store.problem { Section { Text(problem).foregroundStyle(Theme.danger) } }
                    }
                }
                else if let target = service.target { form(target) }
                else { ServiceCatalogList(pick: start) }
            }
            .scrollContentBackground(.hidden).background(Theme.bg)
            .formTitle(title)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if service.waited != nil { Button("Fechar") { close() } }
                    else if service.target != nil, again == nil, edit == nil { Button("Voltar") { start(nil) }.disabled(busy) }
                    else { Button("Cancelar") { close() }.disabled(busy) }
                }
                if let target = service.target, service.waited == nil {
                    ToolbarItem(placement: .confirmationAction) {
                        SavingButton(edit == nil ? "Conectar" : "Testar e salvar", busy: busy, disabled: !confirmed || service.missingRecoveryFields) { connect(target) }
                    }
                }
            }
            .interactiveDismissDisabled(busy)
        }
        .tint(Theme.accent)
        // The server says that this sign-in ended, however the person came back.
        .onChange(of: wait) { if $1 == .connected { close() } }
        // Out of the right to connect services, or signed out: nothing of it stays.
        .onChange(of: store.managesConnections) { if !$1 { close() } }
        .onChange(of: service.typed["url"]) { service.typed["confirmedOrigin"] = nil }
        .onDisappear { opening.leave() }
        .announces(service.unopened ? SignInStep.unopened : nil)
        // By the clock and not by a timer of ten minutes: the phone sleeps while the person is in the browser.
        .task(id: service.waited) {
            while service.waited != nil, !Task.isCancelled {
                now = Date()
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    private var title: String {
        switch service.target {
        case nil: String(localized: "Conectar um serviço")
        case .address: String(localized: "Conectar pelo endereço")
        case .service(let s): String(localized: "Conectar \(s.name)")
        case .again(let c, _): String(localized: "Conectar \(c.name) de novo")
        case .edit(let c): String(localized: "Editar \(c.name)")
        }
    }

    private func entry(_ target: ServiceTarget) -> CatalogService? {
        switch target {
        case .service(let s): s
        case .again(_, let s): s
        case .address, .edit: nil
        }
    }

    private func form(_ target: ServiceTarget) -> some View {
        Form {
            WholeTitle()
            if let entry = entry(target) {
                Section {
                    HStack(spacing: 12) {
                        ServiceMark(name: entry.name, category: entry.category)
                        Text(entry.about).foregroundStyle(Theme.text2)
                    }
                }
                if let warning = entry.warning { Section { Text(warning) } }
                if let note = entry.note { Section { Text(note) } }
            }
            if let can = target.abilities { Abilities(can: can) }
            Group {
                if target == .address { AddressFields(typed: $service.typed) }
                if let edit { AddressFields(edit: edit, typed: $service.typed) }
                if let move {
                    Section {
                        Toggle("Confirmar nova origem", isOn: Binding(get: { confirmed }, set: { on in
                            service.typed["confirmedOrigin"] = on ? move : nil
                        }))
                    } footer: { Text("Os agentes com acesso passarão a usar \(move).") }
                }
                ForEach(target.fields(service.typed)) { f in
                    Section {
                        Asked(id: f.id, placeholder: f.placeholder, secret: f.secret, typed: $service.typed)
                    } header: { Text(f.label ?? String(localized: "Token")) } footer: {
                        if let edit, edit.auth == .token, edit.state != .unreadable, move == nil, f.id == "token" { Text("Deixe em branco para manter o token salvo.") }
                        else if let hint = f.hint { Text(hint) }
                    }
                }
                if service.asksApp {
                    let callback = store.connections?.callback ?? ""
                    OwnApp(guide: ServiceCatalog.shared.guide(entry(target)?.app, callback: callback), callback: callback, typed: $service.typed)
                }
            }
            .disabled(busy)
            if let error { Section { Text(error).foregroundStyle(Theme.danger) } }
            if target.atItsPage(service.typed) { Section { Text("Você entra na página do serviço, que abre no navegador. Use uma conta que tenha só o que os agentes precisam.") } }
            Section { Text("Tudo o que os agentes fizerem lá sai na conta usada para entrar. O que dá acesso a ela fica criptografado e não aparece de novo.").font(.footnote).foregroundStyle(Theme.text2) }
        }
    }

    private func close() {
        opening.leave()
        dismiss()
    }

    private func start(_ to: ServiceTarget?) {
        opening.leave()
        service = ServiceForm(to)
        failed = nil
        store.problem = nil
    }

    private func connect(_ target: ServiceTarget) {
        guard !service.missingRecoveryFields, let turn = opening.ask() else { return }
        failed = nil
        Task { await go(target, turn) }
    }

    private func go(_ target: ServiceTarget, _ turn: Int) async {
        do {
            let out = try await store.connect(target, service.typed)
            guard let answer = opening.answered(turn, out, manages: store.managesConnections) else { return }
            now = Date()
            service.answered(answer.out, now: now)
            if answer.out == .connected { close() }
            if service.waited != nil { store.problem = nil }
            guard let page = answer.opens else { return }
            SignInsUnderWay.here.begin(store.server.id.uuidString, now: now)
            await show(page)
        } catch { if opening.failed(turn) { failed = error.localizedDescription } }
    }

    /// Straight to the phone's browser: the app's own way with links would keep one of the server's host inside.
    private func show(_ page: SignInPage) async {
        service.shown(page.page, true) // so that failing again is said again
        let opened = await UIApplication.shared.open(page.url)
        service.shown(page.page, opened)
    }
}

extension SignInsUnderWay {
    /// This phone's, across launches: a way back from one of them may open its server (Home).
    static var here: SignInsUnderWay {
        get { SignInsUnderWay(kept: UserDefaults.standard.dictionary(forKey: "signInsUnderWay")) }
        set { UserDefaults.standard.set(newValue.kept, forKey: "signInsUnderWay") }
    }
}

/// What the service lets agents do, by the two levels of access each may get, in the words of the page (ConnectService.tsx).
private struct Abilities: View {
    let can: ServiceAbilities

    var body: some View {
        Section {
            level(Text("Leitura"), can.reads)
            if let writes = can.writes { level(Text("Escrita"), writes, Text("Cada mudança espera a aprovação de quem fez o pedido.")) }
        } header: { Text("O que os agentes poderão fazer") } footer: { Text("Nenhum agente tem acesso até você escolher quais, depois de conectar. A lista exata de ferramentas também aparece ali.") }
    }

    private func level(_ title: Text, _ what: String, _ note: Text? = nil) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            title.fontWeight(.medium)
            Text(what).foregroundStyle(Theme.text2)
            if let note { note.font(.footnote).foregroundStyle(Theme.text2) }
        }
        .accessibilityElement(children: .combine)
    }
}

/// What is asked here is an address, a name of theirs or a key: nothing to correct, to suggest or to fill in.
private struct Asked: View {
    let id: String
    var placeholder = ""
    var secret = false
    @Binding var typed: [String: String]

    var body: some View {
        let value = Binding(get: { typed[id] ?? "" }, set: { typed[id] = $0 })
        Group {
            if secret { SecureField(placeholder, text: value).privacySensitive() } else { TextField(placeholder, text: value) }
        }
        .textInputAutocapitalization(.never).autocorrectionDisabled().textContentType(nil)
    }
}

private struct AddressFields: View {
    var edit: Connection? = nil
    @Binding var typed: [String: String]

    var body: some View {
        Section {
            Asked(id: "url", placeholder: "https://mcp.example.com/mcp", typed: $typed).keyboardType(.URL)
        } header: { Text("Endereço do servidor MCP") } footer: {
            if edit?.state == .unreadable { Text("Informe o endereço do serviço e, se usar autenticação por token, informe um novo token.") }
            else if let edit { Text("Origem atual: \(edit.origin). Deixe em branco para manter o endereço atual.") }
            else { Text("O endereço MCP remoto do serviço, começando com https://.") }
        }
        if edit == nil { Section("Nome aqui") { Asked(id: "name", typed: $typed) } }
        Section {
            Picker("Como entrar", selection: Binding(get: { typed["auth"] ?? ConnectionAuth.oauth.rawValue }, set: { typed["auth"] = $0 })) {
                Text("Na página do serviço (OAuth)").tag(ConnectionAuth.oauth.rawValue)
                Text("Com um token").tag(ConnectionAuth.token.rawValue)
                Text("Não pede entrada").tag(ConnectionAuth.none.rawValue)
            }
        }
    }
}

/// The company's own app at the service, for one that signs in no app it hasn't met: how to make it, and what it gave.
private struct OwnApp: View {
    let guide: OwnAppGuide?
    let callback: String
    @Binding var typed: [String: String]
    @State private var copied = false // said here: the app's own notice is under the sheet
    @Environment(\.openURL) private var openURL

    var body: some View {
        Section(guide?.title ?? String(localized: "Um aplicativo da sua empresa")) {
            Text(guide?.lead ?? String(localized: "Este serviço não cadastra aplicativos novos sozinho. Crie um nas configurações de desenvolvedor dele, com o endereço de retorno abaixo, e cole aqui o que ele der.")).foregroundStyle(Theme.text2)
            ForEach(Array((guide?.steps ?? []).enumerated()), id: \.offset) { i, step in
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: "\(i + 1). \(step.linkText ?? "")\(step.text)")
                    if let link = step.link.flatMap(URL.init(string:)), let words = step.linkText { Button(words) { openURL(link) }.font(.callout.weight(.semibold)) }
                }
            }
        }
        Section("Endereço de retorno") {
            Text(callback).font(.callout.monospaced()).textSelection(.enabled)
            Button(copied ? "Endereço copiado" : "Copiar endereço", systemImage: copied ? "checkmark" : "doc.on.doc") {
                UIPasteboard.general.string = callback
                copied = true
            }
        }
        ForEach(OwnAppGuide.fields(guide)) { f in
            Section {
                Asked(id: f.id, placeholder: f.placeholder, secret: f.secret, typed: $typed)
            } header: { Text(f.label ?? "") } footer: { if let hint = f.hint { Text(hint) } }
        }
    }
}

/// Waiting for the sign-in at the service's own page, with the way to open it again. Being drawn opens nothing, so
/// coming back to the app doesn't either. Only on https: with any other there is no button, and why is said.
private struct SignInStep: View {
    let page: String
    let wait: WaitedSignIn.Wait
    let unopened: Bool
    let open: (SignInPage) -> Void
    let again: () -> Void

    static var unopened: String { String(localized: "Não consegui abrir o navegador do celular. Toque em “Abrir a página de entrada” para tentar de novo.") }

    /// Nothing more comes of it, and why.
    private var ended: String? {
        switch wait {
        case .waiting, .connected: nil
        case .refused: String(localized: "A entrada foi recusada. Nada foi conectado.")
        case .over(let why): why ?? String(localized: "O prazo de 10 minutos para entrar passou.")
        }
    }

    var body: some View {
        if let ended {
            Section {
                Text(ended).foregroundStyle(Theme.danger)
                Button("Começar de novo", systemImage: "arrow.clockwise", action: again)
            }
        } else if let safe = SignInPage(page) {
            Section {
                Text("Termine de entrar em \(safe.host), na página que abre no navegador.")
                if unopened { Text(Self.unopened).foregroundStyle(Theme.danger) }
                Button("Abrir a página de entrada", systemImage: "safari") { open(safe) }
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Esperando você entrar…").font(.footnote).foregroundStyle(Theme.text3)
                }
            } footer: { Text("A página não abriu? Use o botão acima. No fim, ela não volta ao app sozinha: toque em “Abrir no app” se ela mostrar, ou volte você ao app se ela disser que o serviço está conectado. Aí esta tela fecha. O link vale por 10 minutos. Se o serviço recusar, feche e comece de novo.") }
        } else {
            Section { Text("O serviço deu uma página de entrada que não é um endereço https seguro, então o app não abre. Nada foi conectado.").foregroundStyle(Theme.danger) }
        }
    }
}

private struct ServiceCatalogList: View {
    let pick: (ServiceTarget?) -> Void
    @State private var query = ""

    var body: some View {
        let all = ServiceCatalog.shared, found = all.search(query)
        List {
            Section { Button("Conectar pelo endereço", systemImage: "link") { pick(.address) } }.listRowBackground(Theme.panel)
            if found.isEmpty {
                Section { Text("Nada com “\(query.trimmingCharacters(in: .whitespaces))” aqui. Se o serviço tem um servidor MCP, conecte pelo endereço.").foregroundStyle(Theme.text2) }
                    .listRowBackground(Theme.panel)
            }
            ForEach(all.categories) { k in
                let items = found.filter { $0.category == k.id }
                if !items.isEmpty {
                    Section(k.name) { ForEach(items) { s in Button { pick(.service(s)) } label: { row(s) }.buttonStyle(.plain) } }.listRowBackground(Theme.panel)
                }
            }
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Buscar conectores")
        .autocorrectionDisabled()
    }

    private func row(_ s: CatalogService) -> some View {
        HStack(spacing: 12) {
            ServiceMark(name: s.name, category: s.category)
            VStack(alignment: .leading, spacing: 2) {
                Text(s.name).font(.body.weight(.medium)).foregroundStyle(Theme.text)
                Text(s.about).font(.caption).foregroundStyle(Theme.text3).lines(2)
            }
            Spacer()
            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.text3)
        }
        .contentShape(Rectangle())
    }
}
