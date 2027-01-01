import SwiftUI
import TucanoCore

// The package of another app, as the page has it (src/renderer/src/components/AgentTransferOut.tsx): which app it
// is from, and what of it doesn't come in, with what the agent goes without here.

struct ComesFrom: View {
    let origin: FileOrigin

    var body: some View {
        if origin.from == "openclaw" {
            Section {
                Text("Este é um Template do OpenClaw, na versão 1 do formato.")
                if !origin.out.isEmpty { Text("Veja abaixo o que dele fica de fora.") }
            }
        }
    }
}

struct StaysThere: View {
    let origin: FileOrigin

    var body: some View {
        if !origin.out.isEmpty {
            Section {
                ForEach(origin.out, id: \.what) { FileOutRow(o: $0) }
            } header: {
                if origin.from == "openclaw" { Text("Está no pacote do OpenClaw e não entra") } else { Text("Está no arquivo e não entra") }
            }
        }
    }
}

/// The names are the package's, so they go in the box of what a file says.
private struct FileOutRow: View {
    let o: FileOrigin.Out

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let goesWithout { Text(verbatim: goesWithout) }
            Quoted(text: o.names.map(oneLine).joined(separator: "\n"), title: goesWithout ?? String(localized: "Está no arquivo e não entra"))
            if let more = o.more, more > 0 { Text("E mais \(more).").font(.footnote).foregroundStyle(Theme.text2) }
        }
    }

    /// Nil for a kind this app doesn't know: the names say enough.
    private var goesWithout: String? {
        switch o.what {
        case "connections": String(localized: "Conexões. O agente só usa esses serviços depois que você conectar aqui e liberar para ele.")
        case "plugins": String(localized: "Plugins. O que eles faziam lá, o agente não faz aqui.")
        case "routines": String(localized: "O que rodava sozinho. Aqui nada roda até você criar uma rotina para isso.")
        case "skills": String(localized: "Skills que o pacote só cita pelo nome. O agente fica sem elas até alguém adicionar o texto aqui.")
        case "skill-parts": String(localized: "Arquivos e ajustes destas skills. Só o texto entra, e um passo que precise do resto não funciona.")
        case "files": String(localized: "Arquivos. O agente não os lê aqui.")
        case "first-run": String(localized: "A primeira conversa. O agente não começa perguntando o que está lá.")
        case "settings": String(localized: "Ajustes. Aqui valem os que você escolher na página do agente.")
        case "unknown": String(localized: "Partes que esta versão não conhece. Veja no OpenClaw o que elas fazem antes de liberar o agente.")
        default: nil
        }
    }
}
