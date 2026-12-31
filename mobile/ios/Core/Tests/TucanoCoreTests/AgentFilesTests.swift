import Foundation
import Testing
@testable import TucanoCore

/// The same cases as the Android app's (AgentFiles.test.ts).
struct AgentFilesTests {
    private static func decoded<T: Decodable>(_ json: String) -> T { try! JSONDecoder().decode(T.self, from: Data(json.utf8)) }
    private static func agent(_ id: String, _ more: String = "") -> Agent {
        decoded(#"{"id":"\#(id)","name":"\#(id.uppercased())","handle":"\#(id)"\#(more)}"#)
    }
    private static func channel(_ more: String = #","members":["lia"]"#) -> Conversation {
        decoded(#"{"id":"c","kind":"channel","name":"team"\#(more)}"#)
    }
    private static func dm(_ name: String) -> Conversation { decoded(#"{"id":"d","kind":"dm","name":"\#(name)"}"#) }

    private let lia = agent("lia"), bob = agent("bob")
    private var agents: [Agent] {
        [lia, bob, Self.agent("old", #","archived":true"#), Self.agent("trial", #","testing":true"#), Self.agent("tuca", #","kind":"tuca""#)]
    }
    private func says(_ text: String, _ c: Conversation? = channel(), shared: Bool = false) -> [String] {
        Mentions.called(by: text, in: c, agents: agents, shared: shared).map(\.id)
    }

    private static let mb = 1024 * 1024
    private static let pdf = Data("%PDF-1.4 made up".utf8), notes = Data("plain notes, and no more".utf8)
    private static func pdf(_ size: Int) -> Data { Data("%PDF-".utf8) + Data(count: size - 5) }

    @Test("ZIPs need separate leave and count towards the file limits")
    func archive() {
        let files = [Self.notes, Self.notes]
        let offer = FileOffer("read", files: files, names: ["a.ZIP", "other.txt"], called: [lia]) { _ in false }
        #expect(offer?.leave == FileLeave(any: false, to: ["lia"], zip: true))
        let over = FileOffer("read", files: files + [Self.pdf, Self.pdf, Self.pdf], names: ["a.zip"], called: [lia]) { _ in true }
        #expect(over?.over == .count && over?.leave == nil)
    }

    @Test("one channel mention is offered, only in a channel")
    func channelMention() {
        #expect(Person(id: "p", name: "All Lima").handle == "alllima")
        #expect(Mentions.channel("", in: Self.channel()) == "everyone")
        #expect(Mentions.channel("ev", in: Self.channel()) == "everyone")
        #expect(Mentions.channel("al", in: Self.channel()) == "all")
        #expect(Mentions.channel("alex", in: Self.channel()) == nil)
        for c in [nil, Self.dm("lia"), Self.channel(#","pair":true"#), Self.channel(#","archived":true"#)] {
            #expect(Mentions.channel("", in: c) == nil)
        }
    }

    @Test("a long personal handle does not call the default agent")
    func longPersonalHandle() {
        let last = String(repeating: "a", count: 51)
        let person = Person(id: "p", name: "Everyone " + last)
        let text = "@" + person.handle
        #expect(Mentions.handles(text) == ["everyone" + last])
        #expect(says(text).isEmpty)
    }

    @Test("a channel mention never sends files to an agent, even one with the same handle")
    func peopleOnly() {
        let team = agents + [Self.agent("all"), Self.agent("everyone")]
        #expect(Mentions.called(by: "@ALL @everyone", in: Self.channel(), agents: team, shared: false).isEmpty)
        #expect(Mentions.called(by: "@everyone @lia", in: Self.channel(), agents: team, shared: true).map(\.id) == ["lia"])
    }

    @Test("a direct conversation calls its agent, whatever is written")
    func direct() {
        #expect(says("hi @bob", Self.dm("lia")) == ["lia"])
        #expect(says("hi", Self.dm("old")).isEmpty)
        // One in test answers whoever talks to it there.
        #expect(says("hi", Self.dm("trial")) == ["trial"])
        #expect(says("hi", Self.dm("tuca")) == ["tuca"])
        #expect(says("hi", Self.dm("unknown")).isEmpty)
    }

    @Test("a channel calls the ones named, once each and in order, with or without other people")
    func named() {
        #expect(says("@Bob and @lia, and @bob again", shared: true) == ["bob", "lia"])
        #expect(says("@bob", Self.channel("")) == ["bob"])
        // Whoever the server calls is named, of the team or not.
        #expect(says("@tuca and @lia") == ["tuca", "lia"])
        #expect(says("hi", Self.channel(#","members":["tuca"]"#)) == ["tuca"])
        // One archived, one in test, one that isn't here: nobody else answers in their place.
        for name in ["old", "trial", "unknown"] { #expect(says("@\(name) hi").isEmpty) }
    }

    @Test("with no name, only the one agent of a channel where the person is alone, unless someone chose who answers")
    func alone() {
        #expect(says("hi") == ["lia"])
        #expect(says("hi", Self.channel(#","members":["lia","old"]"#)) == ["lia"])
        #expect(says("  ").isEmpty)
        #expect(says("hi", shared: true).isEmpty)
        #expect(says("hi", Self.channel(#","members":["lia"],"answers":"lead""#)).isEmpty)
        #expect(says("hi", Self.channel(#","members":["lia","bob"]"#)).isEmpty)
        // One this person can't see may be there too: the server counts it.
        #expect(says("hi", Self.channel(#","members":["lia","hidden"]"#)).isEmpty)
        #expect(says("hi", Self.channel("")).isEmpty)
    }

    @Test("nobody is called between two people, in a conversation set aside or in one that isn't here")
    func nobody() {
        #expect(says("@lia hi", Self.channel(#","pair":true"#)).isEmpty)
        #expect(says("@lia hi", Self.channel(#","archived":true"#)).isEmpty)
        #expect(says("@lia hi", nil).isEmpty)
    }

    @Test("names are read as the server reads them")
    func handles() {
        #expect(Mentions.handles("@lia, (@bob) é@ana x@no @@no a_@no @x `@code` @a-b- @LIA @anaé") == ["lia", "bob", "ana", "a-b"])
        #expect(Mentions.handles("```\n@lia\n``` @bob\n~~~ @open") == ["bob"])
    }

    private func offer(_ files: [Data], called: [Agent]? = nil, text: String = "read", computes: (Agent) -> Bool = { _ in false }) -> FileOffer? {
        FileOffer(text, files: files, called: called ?? [lia], computes: computes)
    }

    @Test("the option is there for a picture or a PDF, by what is in the file")
    func kinds() {
        let pictures = [Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1]), Data([0xFF, 0xD8, 0xFF, 0xE0]), Data("GIF89a".utf8), Data("RIFF1234WEBPVP8 ".utf8)]
        for file in pictures + [Self.pdf] { #expect(offer([file])?.leave == FileLeave(any: false, to: ["lia"])) }
        #expect(offer([Self.notes, Self.pdf], called: [bob, lia])?.leave == FileLeave(any: false, to: ["bob", "lia"]))
        #expect(offer([Self.notes]) == nil)
        #expect(offer([Data("RIFF1234WAVEfmt ".utf8)]) == nil)
        #expect(offer([Data()]) == nil)
    }

    @Test("it is for any file when every agent has a computer to open it on")
    func computers() {
        #expect(offer([Self.notes]) { _ in true }?.leave == FileLeave(any: true, to: ["lia"]))
        #expect(offer([Self.notes, Self.pdf], called: [lia, bob]) { $0.id == "lia" }?.leave == FileLeave(any: false, to: ["lia", "bob"]))
        // Of several, one runs code at a time.
        #expect(offer([Self.notes], called: [lia, bob]) { _ in true }?.takesTurns == true)
        #expect(offer([Self.notes]) { _ in true }?.takesTurns == false)
        #expect(offer([Self.pdf], called: [lia, bob])?.takesTurns == false)
        #expect(offer([Self.notes], called: [lia, bob]) { $0.id == "lia" } == nil)
    }

    @Test("it isn't there without an agent, a file or words")
    func nothing() {
        #expect(offer([Self.pdf], called: []) == nil)
        #expect(offer([]) { _ in true } == nil)
        #expect(offer([Self.pdf], text: " \n") == nil)
    }

    @Test("over the limits it says which and gives no leave, unless the files go to a computer")
    func limits() {
        func over(_ sizes: Int...) -> FileOffer? { offer(sizes.map(Self.pdf)) }
        #expect(over(Self.mb, Self.mb, Self.mb)?.over == nil)
        #expect(over(9, 9, 9, 9)?.over == .count)
        #expect(over(9, 9, 9, 9)?.leave == nil)
        #expect(over(5 * Self.mb)?.over == nil)
        #expect(over(5 * Self.mb + 1)?.over == .size)
        #expect(over(4 * Self.mb, 4 * Self.mb)?.over == nil)
        #expect(over(4 * Self.mb, 4 * Self.mb, 9)?.over == .total)
        // What stays in the chat doesn't count.
        #expect(offer([Self.pdf, Self.notes, Self.notes, Self.notes])?.leave != nil)
        #expect(offer(Array(repeating: Self.pdf, count: 4)) { _ in true }?.leave == FileLeave(any: true, to: ["lia"]))
    }

    /// The option as the Store asks for it.
    @MainActor private func offered(_ files: Data..., text: String = "read", in c: Conversation? = dm("lia"), people: Int = 1,
                                    replies: ReplyAccess? = ReplyAccess(available: true, paused: false), computers: ComputerBook) -> FileLeave? {
        let draft = ChatDraft(text: text) { _ in }
        draft.images = files.filter { $0.starts(with: [0xFF]) }.map { ("p", "image/jpeg", $0) }
        draft.docs = files.filter { !$0.starts(with: [0xFF]) }.map { ("d", $0) }
        let people: [Person] = (0..<people).map { Self.decoded(#"{"id":"p\#($0)","name":"P"}"#) }
        return FileOffer(draft, in: c, agents: agents, people: people, replies: replies, computers: computers)?.leave
    }

    @MainActor @Test("the option is there only while the server says that agents answer")
    func answering() {
        let none = ComputerBook(Line("null"))
        let yes = FileLeave(any: false, to: ["lia"])
        #expect(offered(Self.pdf, computers: none) == yes)
        #expect(offered(Self.pdf, replies: nil, computers: none) == nil)
        #expect(offered(Self.pdf, replies: ReplyAccess(available: true, paused: true), computers: none) == nil)
        #expect(offered(Self.pdf, replies: ReplyAccess(available: false, paused: false), computers: none) == nil)
    }

    @MainActor @Test("with other people here, it takes a name in the message, and it counts photos and files alike")
    func others() {
        let none = ComputerBook(Line("null"))
        #expect(offered(Self.pdf, in: Self.channel(), computers: none) != nil)
        #expect(offered(Self.pdf, in: Self.channel(), people: 2, computers: none) == nil)
        #expect(offered(Self.pdf, text: "@bob read", in: Self.channel(), people: 2, computers: none)?.to == ["bob"])
        let photo = Data([0xFF, 0xD8, 0xFF, 0xE0])
        #expect(offered(photo, computers: none) != nil)
        #expect(offered(photo, photo, Self.pdf, computers: none) != nil)
        #expect(offered(photo, photo, Self.pdf, Self.pdf, computers: none) == nil)
    }

    @MainActor @Test("it is for any file only with a computer that is there, on and isolated")
    func ready() async {
        func reach(_ runners: String, agents: String = #""lia""#) async -> FileLeave? {
            let line = Line(#"{"agents":[\#(agents)],"reaches":true,"runners":[\#(runners)],"server":"https://example.test"}"#)
            let book = ComputerBook(line)
            await book.read()
            return withExtendedLifetime(line) { offered(Self.notes, computers: book) }
        }
        func runner(_ connected: Bool, _ ready: Int) -> String { #"{"id":"r","name":"Main","connected":\#(connected),"ready":\#(ready),"refused":0,"silent":0}"# }
        #expect(await reach(runner(true, 1)) == FileLeave(any: true, to: ["lia"]))
        #expect(await reach(runner(true, 1), agents: "") == nil)
        #expect(await reach(runner(false, 1)) == nil)
        #expect(await reach(runner(true, 0)) == nil)
        #expect(await reach("") == nil)
    }

    @MainActor @Test("nor while nobody knows whether the computer is still there")
    func lost() async {
        let line = Line(#"{"agents":["lia"],"reaches":true,"runners":[{"id":"r","name":"Main","connected":true,"ready":1,"refused":0,"silent":0}],"server":"https://example.test"}"#)
        let book = ComputerBook(line)
        await book.read()
        #expect(offered(Self.notes, computers: book) != nil)
        line.answer = nil
        await book.read()
        #expect(book.lost)
        #expect(offered(Self.notes, computers: book) == nil)
        withExtendedLifetime(line) {}
    }

    @MainActor private func sending(_ leave: FileLeave?, thread: String? = nil) -> PendingSend {
        let draft = ChatDraft(text: " read ") { _ in }
        draft.images = [("p", "image/png", Data([1]))]
        draft.docs = [("d", Data([2]))]
        draft.leave = leave
        return PendingSend(draft, to: "c", thread: thread)
    }

    @MainActor @Test("a message that waited goes only to the agents the person allowed, in any order")
    func reaches() {
        let both = sending(FileLeave(any: false, to: ["lia", "bob"])), one = sending(FileLeave(any: false, to: ["lia"]))
        #expect(both.reaches([bob, lia]))
        #expect(!both.reaches([lia]))
        #expect(!one.reaches([lia, bob]))
        #expect(!one.reaches([bob]))
        #expect(!one.reaches([]))
        // Without a leave no agent gets its files, and it goes.
        #expect(sending(nil).reaches([bob]))
    }

    /// How a message on its way is once it was sent: what becomes of it, its state, and whether it is in doubt.
    @MainActor private func ended(_ end: SendEnd, lost: Bool = false, checked: Bool = false) -> (PendingSend.After, PendingSend.State, Bool) {
        var item = sending(nil)
        item.state = .sending
        let after = item.ended(end, lost: lost, checked: checked)
        return (after, item.state, item.doubt)
    }

    @MainActor @Test("one whose line went is checked again once, and nothing stays of a conversation the person lost")
    func after() {
        #expect(ended(.sent).0 == .over)
        #expect(ended(.unsent) == (.again, .queued, false))
        #expect(ended(.unsent, checked: true) == (.failed, .failed, false))
        for end in [SendEnd.sent, .refused, .unsure, .unsent] {
            for checked in [true, false] { #expect(ended(end, lost: true, checked: checked).0 == .over) }
        }
    }

    @MainActor @Test("one that may have arrived is in doubt until it goes, and a refused one isn't")
    func doubt() throws {
        for checked in [true, false] {
            #expect(ended(.refused, checked: checked) == (.failed, .failed, false))
            #expect(ended(.unsure, checked: checked) == (.failed, .failed, true))
        }
        var item = sending(nil)
        let sent = item.params
        _ = item.ended(.unsure, lost: false, checked: false)
        var kept = try JSONDecoder().decode(PendingSend.self, from: JSONEncoder().encode(item))
        #expect(kept.doubt && kept.params == sent)
        // The server's no to the second try says nothing of the first.
        _ = kept.ended(.refused, lost: false, checked: false)
        #expect(kept.doubt && kept.state == .failed)
    }

    @MainActor @Test("in doubt for longer than the server remembers it, it goes again only when the person says so")
    func tooOld() throws {
        let week: TimeInterval = 7 * 24 * 3600
        func item(_ age: TimeInterval, doubt: Bool = true) -> PendingSend {
            var it = sending(nil)
            it.created = Date(timeIntervalSinceNow: -age)
            _ = it.ended(doubt ? .unsure : .refused, lost: false, checked: false)
            return it
        }
        #expect(!item(week - 7200).mayRepeat && !item(week * 2, doubt: false).mayRepeat)
        var old = item(week)
        #expect(old.mayRepeat && old.held)
        old.retry(sure: false)
        #expect(old.state == .queued && old.held)
        old.retry(sure: true)
        let kept = try JSONDecoder().decode(PendingSend.self, from: JSONEncoder().encode(old))
        #expect(kept.state == .queued && kept.mayRepeat && !kept.held)
    }

    @MainActor @Test("on its way when the app closed, it is in doubt when it opens, and the others are as they were")
    func reopened() {
        for (state, now, doubt) in [(PendingSend.State.sending, PendingSend.State.failed, true), (.queued, .queued, false), (.failed, .failed, false)] {
            var item = sending(nil)
            item.state = state
            item.reopened()
            #expect(item.state == now && item.doubt == doubt)
        }
    }

    @MainActor @Test("the server hears of a leave only when there is one, with the message's own id, also after it was kept")
    func params() throws {
        for (leave, more) in [(nil, [:]), (FileLeave(any: false, to: ["lia", "bob"]), ["shareFiles": .bool(true), "shareFilesWith": .array([.string("lia"), .string("bob")])]),
                              (FileLeave(any: false, to: ["lia"], zip: true), ["shareFiles": .bool(true), "shareFilesWith": .array([.string("lia")]), "shareZip": .bool(true)]),
                              // Nobody allowed is said too: a client that says nothing is another thing.
                              (FileLeave(any: false, to: []), ["shareFiles": .bool(true), "shareFilesWith": .array([])]),
                              (FileLeave(any: true, to: ["lia"]), ["shareFiles": .bool(true), "shareFilesWith": .array([.string("lia")]), "shareAnyFile": .bool(true)])] as [(FileLeave?, [String: JSON])] {
            let item = sending(leave, thread: "root")
            let plain: [String: JSON] = [
                "conversationId": .string("c"), "threadId": .string("root"), "text": .string("read"), "clientId": .string(item.id.uuidString),
                "images": .array([.object(["name": .string("p"), "mime": .string("image/png"), "data": .string("AQ==")])]),
                "files": .array([.object(["name": .string("d"), "data": .string("Ag==")])]),
            ]
            #expect(item.params == plain.merging(more) { $1 })
            let kept = try JSONDecoder().decode(PendingSend.self, from: JSONEncoder().encode(item))
            #expect(kept.params == item.params && kept.leave == leave)
        }
    }

    @Test("the server says that a message calls others: the person is asked to choose again, and for no other refusal")
    func refused() {
        #expect(PendingSend.notSent("It calls others.", code: PendingSend.otherAgents)
            == "A mensagem agora chama outros agentes e não foi enviada. Edite-a para escolher de novo se eles recebem os arquivos.")
        // And the phone, behind on who answers, reads it again.
        #expect(PendingSend.behind(PendingSend.otherAgents) && !PendingSend.behind("conflict") && !PendingSend.behind(nil))
        for code in ["conflict", nil] { #expect(PendingSend.notSent("Too many.", code: code) == "Não consegui enviar a mensagem. Too many.") }
    }

    @Test("a message kept by the app of before has no leave")
    func before() {
        let old: PendingSend = Self.decoded(#"{"state":"queued","id":"8C0D7F1E-6A55-4E0B-9B8C-1D0C6B0F0A11","created":1,"conversation":"c","text":"hi","media":{"images":[],"docs":[]}}"#)
        #expect(old.leave == nil && old.params["shareFiles"] == nil && old.text == "hi" && !old.doubt)
    }

    @MainActor @Test("brought back to the field, a message asks again about its files")
    func edit() {
        let item = sending(FileLeave(any: false, to: ["lia"]))
        let draft = ChatDraft(text: "") { _ in }
        item.edit(draft)
        #expect(draft.text == "read" && draft.images.count == 1 && draft.docs.count == 1)
        #expect(draft.leave == nil)
    }
}

/// An administrator's line, whose server says the same of the computers every time (nil: it doesn't answer).
@MainActor private final class Line: ComputerLine {
    struct NoAnswer: InviteFailure { let offline = true }
    var answer: String?
    let isAdmin = true
    init(_ answer: String?) { self.answer = answer }
    func serves(_ need: String...) -> Bool { true }
    func request(_ method: String, _ params: [String: JSON]) async throws -> JSON? {
        guard let answer else { throw NoAnswer() }
        return try JSONDecoder().decode(JSON.self, from: Data(answer.utf8))
    }
}
