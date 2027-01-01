import SwiftUI
import TucanoCore

// The room the files of the chats take, as the page has it (AttachmentRoom.tsx, RoomNear.tsx): in Uso, how much there is and
// whose, for who runs the installation, who frees what nobody else would; each person's own; and that it is nearly full.
// (FileRoom.tsx on Android)

@MainActor private func size(_ bytes: Double) -> String { FileRoomSize.said(bytes, Spoken.shared.locale) }

/// The day and the time, whenever it was. Times are in milliseconds.
@MainActor private func moment(_ ms: Double) -> String { Date(timeIntervalSince1970: ms / 1000).said(.init(date: .abbreviated, time: .shortened)) }

/// How much of it is gone, and how much is left.
private struct RoomUse: View {
    let limit: Double
    let used: Double
    /// What it means that nothing else fits.
    let full: String

    var body: some View {
        let percent = FileRoomSize.percent(used, of: limit), over = percent == 100
        VStack(alignment: .leading, spacing: 8) {
            SideOrStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(size(used)).titleStyle(.figure).foregroundStyle(Theme.text)
                Text("de \(size(limit)) em uso").textStyle(.note).foregroundStyle(Theme.text2)
            }
            .accessibilityElement(children: .combine)
            UseBar(share: Double(percent) / 100, over: over)
            Text(over ? full : String(localized: "\(percent)% usado, restam \(size(limit - used))."))
                .textStyle(.note, over ? .semibold : .regular).foregroundStyle(over ? Theme.danger : Theme.text2)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// One of who the files are of. `free`: whoever reads this may take some away.
private struct WhoseRow: View {
    let name: String
    let used: Double
    var notes: [String] = []
    let busy: Bool
    let free: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            VStack(alignment: .leading, spacing: 4) {
                SideOrStack(alignment: .firstTextBaseline, spacing: 12) {
                    Text(name).textStyle(.body, .semibold).foregroundStyle(Theme.text).frame(maxWidth: .infinity, alignment: .leading)
                    Text(size(used)).textStyle(.note, .semibold).monospacedDigit().foregroundStyle(Theme.text2)
                }
                ForEach(notes, id: \.self) { Text($0).textStyle(.note).foregroundStyle(Theme.text2) }
            }
            .accessibilityElement(children: .combine)
            if let free {
                Button(action: free) {
                    Text("Liberar").textStyle(.detail, .semibold).foregroundStyle(busy ? Theme.text3 : Theme.text).pillLabel()
                        .padding(.horizontal, 16).frame(minHeight: 44).background(Theme.chip, in: Capsule())
                }
                .buttonStyle(.plain).disabled(busy)
                .accessibilityLabel(String(localized: "Liberar espaço: \(name)"))
                .padding(.top, 4)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 10)
    }
}

/// Who the files are of, the most first, and what only the team has.
private struct WhoseFiles: View {
    let report: FileRoomReport
    let ask: (PersonRoom?) -> Void
    @Environment(Store.self) private var store

    var body: some View {
        let room = store.fileRoom
        VStack(alignment: .leading, spacing: 4) {
            Text("De quem são os arquivos").textStyle(.body, .bold).foregroundStyle(Theme.text).accessibilityAddTraits(.isHeader)
            Text("Cada pessoa pode ocupar até \(size(report.personLimit)). Conta para ela o que ela mesma consegue apagar.").textStyle(.note).foregroundStyle(Theme.text2)
            ForEach(report.people) { person in
                WhoseRow(name: person.name, used: person.used, notes: notes(person), busy: room.busy,
                         free: room.frees && person.part != nil ? { ask(person) } : nil)
            }
            if report.team > 0 {
                WhoseRow(name: String(localized: "Só da equipe"), used: report.team,
                         notes: [String(localized: "Arquivos que agentes fizeram em canais e os que estão em conversas que a pessoa deles não lê mais: ela saiu, ou perdeu o canal ou o agente. Nenhuma pessoa consegue apagar sozinha.")],
                         busy: room.busy, free: room.frees && report.teamPart != nil ? { ask(nil) } : nil)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func notes(_ person: PersonRoom) -> [String] {
        var notes: [String] = []
        if person.suspended { notes.append(String(localized: "conta suspensa")) }
        if let unseen = person.unseen {
            notes.append(String(localized: "\(size(unseen)) em conversas que você não lê"))
            if person.part == nil { notes.append(String(localized: "Só o dono da instalação pode liberar.")) }
        }
        return notes
    }
}

/// How many files go, how much and whose, as it was when it was asked for, and that there is no way back.
@MainActor private func whatGoes(_ asked: RoomAsked) -> String {
    let (files, bytes) = (asked.part.files, size(asked.part.bytes))
    let goes = if let person = asked.person {
        String(localized: "Serão apagados \(files) arquivos de \(person.name), \(bytes) no total, em conversas que você não lê.")
    } else {
        String(localized: "Serão apagados \(files) arquivos, \(bytes) no total: os que agentes fizeram em canais e os que estão em conversas que a pessoa deles não lê mais, porque saiu ou perdeu o canal ou o agente. Alguns podem estar em canais que você lê.")
    }
    let stays = String(localized: "Isso não tem volta. As mensagens ficam, com uma linha no lugar dos arquivos. Também ficam as cópias guardadas em Documentos e o que foi enviado depois de \(moment(asked.until)).")
    return "\(goes)\n\n\(stays)"
}

/// In Uso, for the owner and administrators.
struct FileRoomCard: View {
    @Environment(Store.self) private var store
    @State private var asked: RoomAsked?

    var body: some View {
        let room = store.fileRoom
        if room.all.there {
            // It doesn't come back by itself when the role does.
            let standing = asked.flatMap { room.stands($0) ? $0 : nil }
            card(room.all)
                .alert(standing.map { String(localized: "Liberar \(size($0.part.bytes))?") } ?? "",
                       isPresented: Binding(get: { standing != nil }, set: { if !$0 { asked = nil } }), presenting: standing) { asked in
                    Button("Apagar arquivos", role: .destructive) { Task { await store.freeRoom(asked) } }
                    Button("Cancelar", role: .cancel) {}
                } message: { Text(whatGoes($0)) }
                .onChange(of: asked != nil && standing == nil, initial: true) { if $1 { asked = nil } }
                .onAppear { room.all.show() }
                .onDisappear { room.all.hide() }
        }
    }

    private func card(_ all: RoomOnScreen<FileRoomReport>) -> some View {
        let report = all.view
        return VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Espaço dos arquivos").font(.headline).foregroundStyle(Theme.text).accessibilityAddTraits(.isHeader)
                Text("Imagens e arquivos enviados nas conversas, e os que agentes fizeram nelas. As cópias guardadas em Documentos não contam.")
                    .textStyle(.note).foregroundStyle(Theme.text2)
            }
            .fixedSize(horizontal: false, vertical: true)
            if all.lost {
                LoadFailed { all.read() }
            } else if report == nil {
                ProgressView().frame(maxWidth: .infinity, minHeight: 44)
            }
            if let report {
                RoomUse(limit: report.limit, used: report.used, full: String(localized: "Não cabe mais nenhum arquivo: ninguém envia arquivo nas conversas até alguém abrir espaço."))
                if report.used > 0 { WhoseFiles(report: report) { asked = store.fileRoom.asks(report, $0) } }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
    }
}

/// This person's own, and the way to the messages whose files take the most.
struct MyFileRoomCard: View {
    @Environment(Store.self) private var store
    @Environment(\.tabShown) private var tabShown // the tabs behind this one stay on screen, unseen (Root.swift)
    /// What the messages were when what is here was asked for.
    @State private var told: Int?

    var body: some View {
        let mine = store.fileRoom.mine
        if mine.there {
            card(mine)
                .onAppear { told = store.revision; mine.show() }
                .onDisappear { mine.hide() }
                .task(id: tabShown ? store.revision : nil) {
                    // A message of theirs that was deleted, or whose files went, is one of these. Hundreds change together
                    // when room is freed, and one question is enough for all of them, or for what changed behind another tab.
                    guard tabShown else { return }
                    do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
                    if told == store.revision { return }
                    told = store.revision
                    mine.doubt()
                }
        }
    }

    private func card(_ mine: RoomOnScreen<MyFileRoom>) -> some View {
        let own = mine.view
        return VStack(alignment: .leading, spacing: 12) {
            Text("Os seus arquivos nas conversas").textStyle(.body, .bold).foregroundStyle(Theme.text).accessibilityAddTraits(.isHeader)
                .fixedSize(horizontal: false, vertical: true)
            if mine.lost {
                LoadFailed { mine.read() }
            } else if own == nil {
                ProgressView().frame(maxWidth: .infinity, minHeight: 44)
            }
            if let own {
                RoomUse(limit: own.limit, used: own.used, full: String(localized: "Não cabe mais nenhum arquivo: você não envia arquivos nas conversas até apagar algum."))
                if !own.largest.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Os que mais ocupam").textStyle(.body, .bold).foregroundStyle(Theme.text).accessibilityAddTraits(.isHeader)
                        Text("Abra a mensagem para apagar os que você enviou. O arquivo que um agente fez sai quando você apaga a conversa privada com ele.")
                            .textStyle(.note).foregroundStyle(Theme.text2)
                        ForEach(own.largest) { LargestRow(one: $0) }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
    }
}

private struct LargestRow: View {
    let one: LargestFiles
    @Environment(Store.self) private var store
    @Environment(\.tab) private var tab

    var body: some View {
        Button { Task { await store.openMessage(one.messageId, of: one.conversationId, in: tab) } } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(names).textStyle(.body, .semibold).foregroundStyle(Theme.text).lines(3)
                    Text([place, moment(one.at)].compactMap { $0 }.joined(separator: " · ")).textStyle(.note).foregroundStyle(Theme.text2)
                    Text(size(one.bytes)).textStyle(.note, .semibold).monospacedDigit().foregroundStyle(Theme.text2)
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(Theme.text3).accessibilityHidden(true)
            }
            .padding(.vertical, 8).frame(minHeight: 56)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var names: String {
        let name = one.names.first ?? ""
        return one.names.count > 1 ? String(localized: "\(name) e mais \(one.names.count - 1)") : name
    }

    /// What an agent made is in the private chat with it.
    private var place: String? {
        if let agent = one.agentId { return String(localized: "feito por \(store.agent(agent)?.name ?? String(localized: "agente"))") }
        return store.conversation(one.conversationId).map { store.title(of: $0) }
    }
}

/// That the team's is nearly full, for who runs the installation: it opens where some is freed. `among`: of LimitsNearCard.
struct RoomNearCard: View {
    let near: NearRoom
    let among: String
    @Environment(Store.self) private var store
    @State private var standing = Standing()
    @State private var busy = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                IconTile(systemImage: "folder.fill", size: 34).accessibilityHidden(true)
                Text("Espaço dos arquivos").textStyle(.body, .bold).foregroundStyle(Theme.text)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.bottom, 6)
            NearRow(what: String(localized: "\(FileRoomSize.percent(near.used, of: near.limit))% do espaço dos arquivos das conversas já foi usado."),
                    amount: String(localized: "\(size(near.used)) de \(size(near.limit)). Sem espaço, ninguém envia arquivo nas conversas até alguém liberar."),
                    busy: busy, open: { store.go(.usage) }, dismiss: dismiss)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .stands($standing, among: "\(among),\(near.since)")
    }

    private func dismiss() {
        guard !busy else { return }
        guard standing.takes(store) else { return }
        busy = true
        Task {
            defer { busy = false }
            do { _ = try await store.dismiss(near) } catch { store.problem = String(localized: "Não consegui dispensar. Tente de novo.") }
        }
    }
}
