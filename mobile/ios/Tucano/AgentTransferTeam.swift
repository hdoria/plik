import SwiftUI
import TucanoCore

// The routines and the channels of the agents in a file, as the page has them
// (src/renderer/src/components/AgentTransferTeam.tsx): whether they go, and all of each one before it goes or
// comes in. A routine's request is what an agent will be told to do, so it always opens whole.

/// Which way the file goes.
enum FileWay { case out, `in` }

/// Whether they go with the agents: only when the person says so.
struct TakeAlong: View {
    let desk: ExportDesk

    var body: some View {
        Section {
            box(.routines, "As rotinas deles, com os canais em que elas respondem")
            box(.channels, "Os canais em que eles estão")
        } header: { Text("Levar também") } footer: { Text("Só os que você vê aqui. As pessoas deles, quem criou e o que foi dito ali nunca vão.") }
    }

    private func box(_ what: Along, _ title: LocalizedStringKey) -> some View {
        Toggle(isOn: Binding(get: { desk.takes(what) }, set: { if $0 != desk.takes(what) { desk.take(what) } })) { Text(title) }
    }
}

/// "2 canais" and "nenhuma rotina", to say what a file has or what came in.
private func channelCount(_ n: Int) -> String {
    n == 0 ? String(localized: "nenhum canal") : String(localized: "\(n) canais")
}

/// What the file took of them, for who asked: also when it is none, or when the server is from before them.
func tookAlong(_ team: FileTeam?) -> String {
    guard let team else { return String(localized: "Este servidor ainda não põe rotinas nem canais no arquivo, então eles ficaram de fora.") }
    let routines = team.routines.isEmpty ? String(localized: "nenhuma rotina") : String(localized: "\(team.routines.count) rotinas")
    return String(localized: "Ele também tem \(channelCount(team.channels.count)) e \(routines).")
}

/// Who came in, for the notice.
func cameIn(_ agents: Int, _ brought: (channels: Int, routines: Int)) -> String {
    if brought.channels + brought.routines == 0 { return String(localized: "\(agents) agentes entraram em teste.") }
    let routines = brought.routines == 0 ? String(localized: "nenhuma rotina") : String(localized: "\(brought.routines) rotinas desligadas")
    return String(localized: "\(agents) agentes entraram em teste, com \(channelCount(brought.channels)) e \(routines).")
}

/// Every channel, every routine, and what stays where it is, as sections of the form.
struct FileTeamSections: View {
    let team: FileTeam
    let way: FileWay
    /// The server's clock, which the routines go by.
    let zone: String

    var body: some View {
        ForEach(Array(team.channels.enumerated()), id: \.offset) { i, c in
            Section { FileChannelRows(c: c, way: way) } header: {
                if i == 0 { FileTeamHead(title: "Canais", hint: way == .in ? "Cada um entra novo e fechado, só com você. Nenhum canal que já existe muda." : nil) }
            }
        }
        ForEach(Array(team.routines.enumerated()), id: \.offset) { i, r in
            Section { FileRoutineRows(r: r, zone: zone) } header: {
                if i == 0 { FileTeamHead(title: "Rotinas", hint: way == .in ? "Entram desligadas e são suas. Nenhuma roda sozinha até você ligar. As de um canal aparecem quando você adiciona o agente a ele. Os horários seguem o relógio deste servidor." : nil) }
            }
        }
        if !team.stays.isEmpty {
            Section { ForEach(Array(team.stays.enumerated()), id: \.offset) { FileStaying(s: $1) } } header: { Text("Estas rotinas e estes canais ficam de fora") }
        }
    }
}

private struct FileTeamHead: View {
    let title: LocalizedStringKey
    let hint: LocalizedStringKey?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
            if let hint { Text(hint).font(.footnote).foregroundStyle(Theme.text2) }
        }
        .textCase(nil)
    }
}

private struct FileChannelRows: View {
    let c: FileChannel
    let way: FileWay

    var body: some View {
        Said(label: "Canal", text: "#" + c.name)
        if let was = c.was.map({ "#" + oneLine($0) }) { Text(verbatim: String(localized: "\"\(was)\" já está em uso aqui, então entra com este nome.")).font(.footnote) }
        if !c.label.isEmpty { Said(label: "Nome", text: c.label) }
        if !c.topic.unicodeScalars.allSatisfy(\.properties.isWhitespace) { Labeled("Assunto") { Quoted(text: c.topic, title: "#" + c.name) } }
        if !c.agents.isEmpty { Said(label: way == .in ? "Depois de liberar, adicione a ele" : "Agentes", text: c.agents.map(oneLine).joined(separator: ", ")) }
        ForEach(facts, id: \.self) { Text(verbatim: $0).font(.footnote) }
    }

    /// What the app says of it, a thing on each line.
    private var facts: [String] {
        var all: [String] = []
        if c.closed { all.append(String(localized: "Fechado aqui: só quem participa lê, e o nome e o assunto vão no arquivo.")) }
        if let lead = c.lead.map(oneLine) {
            all.append(way == .in ? String(localized: "Depois, nas configurações do canal, escolha \(lead) para responder à mensagem que não menciona ninguém.")
                : String(localized: "\(lead) responde à mensagem que não menciona ninguém."))
        }
        if c.auto { all.append(String(localized: "A IA escolhe quem responde à mensagem que não menciona ninguém.")) }
        if c.threads { all.append(String(localized: "As respostas vão em threads.")) }
        return all
    }
}

private struct FileRoutineRows: View {
    let r: FileRoutine
    let zone: String

    var body: some View {
        Said(label: "Rotina", text: r.name)
        Said(label: "Quem responde", text: place)
        Said(label: "Quando", text: r.times?.words(zone) ?? String(localized: "Este app não sabe mostrar este horário. Confira na página."))
        if r.shared { Text("É do canal, para todos que estão nele.").font(.footnote) }
        Labeled("O que o agente faz") { Quoted(text: r.prompt, title: r.name) }
    }

    private var place: String {
        let agent = oneLine(r.agent)
        guard let channel = r.channel.map(oneLine) else { return String(localized: "\(agent), na conversa privada") }
        return String(localized: "\(agent), em #\(channel)")
    }
}

private struct FileStaying: View {
    let s: FileStays

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let why { Text(verbatim: why).textStyle(.note, .semibold).foregroundStyle(Theme.text2) }
            Quoted(text: s.names.map(oneLine).joined(separator: "\n"), title: why ?? String(localized: "Estas rotinas e estes canais ficam de fora"))
        }
    }

    /// Nil for a reason this app doesn't know: the names say enough.
    private var why: String? {
        switch s.why {
        case "no-channels": String(localized: "Sua conta não pode criar canais aqui, então estes e as rotinas deles ficam de fora:")
        case "no-routines": String(localized: "Sua conta não pode chamar agentes onde estas respondem:")
        case "shared": String(localized: "Só o proprietário ou um administrador adiciona a rotina de um canal:")
        case "trigger": String(localized: "Estas começam por outra coisa que não o horário:")
        case "unfit": String(localized: "Estes não seguem as regras de uma rotina ou de um canal daqui:")
        default: nil
        }
    }
}
