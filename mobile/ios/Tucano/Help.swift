import SwiftUI
import TucanoCore

/// Help, and a way to report something: with the company of the server that is open, or else with who publishes the app
/// (`BrandNames.ways`, Ways in the core).
@MainActor enum Help {
    /// Where the QR code (and the link) that connects this phone is: on the desktop app, and on a server's page.
    nonisolated static var whereToConnect: String {
        String(localized: "No computador: Configurações › Celular › Seu iPhone › Conectar meu iPhone. Num servidor: no navegador, Configurações › Pessoas › Conectar um celular.")
    }

    /// The help page, or else an e-mail. Nil: nobody said how to reach them.
    static func support(_ ways: Ways) -> URL? { ways.page ?? ways.email.map { anything($0) } }

    /// An e-mail about anything (abuse, a problem, a question), or else the help page.
    static func problem(_ ways: Ways) -> URL? { ways.email.map { anything($0) } ?? ways.page }

    private static func anything(_ email: String) -> URL { mail(email, subject: String(localized: "\(BrandNames.shared.name) no iPhone"), body: "") }

    /// Outside the app, whatever the address is: one at the server's own host would open as a page of the server.
    static func open(_ place: URL) { UIApplication.shared.open(place) }

    /// The same, and an e-mail that no app takes goes by the help page. What opens nowhere comes back, as the address for the
    /// person to copy (UnopenedPlace).
    static func reach(_ place: URL, _ ways: Ways) async -> String? {
        if await UIApplication.shared.open(place) { return nil }
        guard let email = ways.email, place.scheme == "mailto" else { return place.absoluteString }
        if let page = ways.page, await UIApplication.shared.open(page) { return nil }
        return email
    }

    /// What someone says is wrong with a message, and who it goes to. With no e-mail and no page, only the person takes it on.
    struct Report {
        let text: String
        let email: String?
        /// The same, as a link that opens the phone's e-mail.
        let mail: URL?
        let page: URL?
    }

    /// A reply or a message: what it said, who said it, where.
    static func report(_ message: Message, by author: String, server: Server) -> Report {
        let ways = BrandNames.shared.ways(for: server)
        let subject = String(localized: "Denúncia: uma mensagem em \(BrandNames.shared.name)")
        let body = String(localized: """
        Conte o que há de errado com esta mensagem (opcional):


        ---
        De: \(author)
        Servidor: \(server.name)
        Mensagem: \(message.id)

        \(message.text)
        """)
        return Report(text: subject + "\n\n" + body, email: ways.email, mail: ways.email.map { mail($0, subject: subject, body: body) }, page: ways.page)
    }

    private static func mail(_ email: String, subject: String, body: String) -> URL { MailLink.url(to: email, subject: subject, body: body) }
}

/// Where a line leads when no app on the phone opens it: the tap would do nothing, and say nothing.
struct UnopenedPlace: ViewModifier {
    @Binding var address: String?

    func body(content: Content) -> some View {
        content.alert("Não abriu neste celular", isPresented: Binding(get: { address != nil }, set: { if !$0 { address = nil } }), presenting: address) { address in
            Button("Copiar endereço") { UIPasteboard.general.string = address }
            Button("Fechar", role: .cancel) {}
        } message: { address in
            Text("O endereço é \(address).")
        }
    }
}

/// A report that no e-mail took: where it should go, and a copy of it. Nothing leaves the phone by itself.
struct UnsentReport: ViewModifier {
    @Binding var report: Help.Report?

    func body(content: Content) -> some View {
        content.alert("Denunciar", isPresented: Binding(get: { report != nil }, set: { if !$0 { report = nil } }), presenting: report) { report in
            if let page = report.page {
                Button("Copiar e abrir") {
                    UIPasteboard.general.string = report.text
                    Help.open(page)
                }
            } else {
                Button("Copiar a denúncia") { UIPasteboard.general.string = report.text }
            }
            Button("Fechar", role: .cancel) {}
        } message: { report in
            Text(whereItGoes(report))
        }
    }

    private func whereItGoes(_ report: Help.Report) -> String {
        // The help page comes first: on a phone that opened no e-mail, it is the way that works.
        if let host = report.page?.host() { return String(localized: "A ajuda fica em \(host). Copie a denúncia e cole lá.") }
        if let email = report.email { return String(localized: "O e-mail não abriu neste celular. Copie a denúncia e mande para \(email).") }
        return String(localized: "Não deu para saber quem recebe denúncias neste servidor. Copie a denúncia e mande para quem cuida dele.")
    }
}
