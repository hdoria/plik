import Foundation
import Testing
@testable import TucanoCore

/// What the phone keeps of where each person stopped reading. Android's core has the same cases (ReadingPlaces.test.ts).
@Suite("Where each person stopped reading")
@MainActor
struct ReadingPlacesTests {
    /// The files of the phone, one for each server. Each test has servers of its own: what was erased is told to all.
    private final class Phone {
        var files: [String: Data] = [:]
    }
    private let phone = Phone()
    private let s = UUID().uuidString
    private let t = UUID().uuidString
    private let chat = ReadingPlaces.name("c", thread: nil)
    private let thread = ReadingPlaces.name("c", thread: "root")
    private let other = ReadingPlaces.name("d", thread: nil)

    private func at(_ id: String) -> ReadingPlace { ReadingPlace(at: 5, id: id, next: "after", offset: -10) }
    private func open(_ person: String? = "me", _ server: String? = nil) -> ReadingPlaces {
        let id = server ?? s
        return ReadingPlaces(server: id, kept: phone.files[id], person: person) { [phone] in phone.files[id] = $0 }
    }
    private func leave(_ places: ReadingPlaces, _ names: String...) {
        for name in names { places.keep(places.visit(name), .at(at(name))) }
    }
    private func written(_ server: String? = nil) -> [String: Any]? {
        phone.files[server ?? s].flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    }
    private func kept(_ server: String? = nil) -> [String] {
        (written(server)?["places"] as? [[String: Any]] ?? []).compactMap { $0["name"] as? String }
    }

    private let rows = [
        ListRow(at: 1, id: "a", top: 10, bottom: 80), ListRow(at: 2, id: "b", top: 80, bottom: 140), ListRow(at: 3, id: "c", top: 140, bottom: 190),
    ]
    /// The screen, 100 down the list, with this much below it.
    private func view(below: Double, height: Double = 500) -> ListView { ListView(top: 100, height: height, content: 100 + height + below) }

    @Test("the place is the first message that shows, how far down it is, when it was said and the one after")
    func spot() {
        #expect(ReadingSpot(rows, in: view(below: 61)) == .at(ReadingPlace(at: 2, id: "b", next: "c", offset: -20)))
        #expect(ReadingSpot(Array(rows[1...1]), in: view(below: 61)) == .at(ReadingPlace(at: 2, id: "b", offset: -20)))
    }

    @Test("it is the end there or kept there, and a list that isn't drawn says nothing")
    func spotAtEnd() {
        #expect(ReadingSpot(rows, in: view(below: 60)) == .end)
        #expect(ReadingSpot(rows, in: view(below: 900), atEnd: true) == .end)
        #expect(ReadingSpot(rows, in: view(below: 900, height: 0)) == nil)
        #expect(ReadingSpot([], in: view(below: 900)) == nil)
    }

    @Test("the way to the end shows from half a screen up")
    func far() {
        #expect([view(below: 250).far, view(below: 251).far, view(below: 251, height: 0).far] == [false, true, false])
        #expect([view(below: 60).atEnd, view(below: 61).atEnd] == [true, false])
    }

    @Test("the places are there when the app opens again, and gone for who left at the end")
    func again() {
        leave(open(), chat, thread)
        #expect([open().of(chat), open().of(thread)] == [at(chat), at(thread)])
        let places = open()
        places.keep(places.visit(chat), .end)
        #expect([open().of(chat), open().of(thread)] == [nil, at(thread)])
    }

    @Test("they hold nothing but where each one is")
    func onlyThePlace() throws {
        leave(open(), chat)
        let file = try #require(written())
        #expect(Set(file.keys) == ["person", "places"])
        let place = try #require((file["places"] as? [[String: Any]])?.first?["place"] as? [String: Any])
        #expect(Set(place.keys) == ["at", "id", "next", "offset"])
    }

    @Test("they are the last 40, with the one just left among them")
    func most() {
        let places = open()
        for n in 0..<41 { leave(places, "chat/\(n)") }
        leave(places, "chat/1", "chat/41")
        #expect(kept().count == 40)
        #expect([open().of("chat/0"), open().of("chat/2")] == [nil, nil])
        #expect(kept().suffix(2) == ["chat/1", "chat/41"])
    }

    @Test("they are apart for each server")
    func servers() {
        leave(open(), chat)
        leave(open("me", t), other)
        #expect([kept(s), kept(t)] == [[chat], [other]])
        ReadingPlaces.erase(t)
        leave(open(), other)
        #expect(kept(s) == [chat, other])
    }

    @Test("they are nobody's until the server says who is here, and never another person's")
    func people() {
        leave(open(), chat)
        let unknown = open(nil)
        leave(unknown, other)
        #expect(unknown.of(chat) == nil && kept() == [chat])
        unknown.opened("me", ["c"])
        #expect(unknown.of(chat) == at(chat))
        let theirs = open("pat")
        #expect(theirs.of(chat) == nil)
        theirs.opened("pat", ["c", "d"])
        #expect(phone.files[s] == nil)
        leave(theirs, other)
        #expect(written()?["person"] as? String == "pat" && kept() == [other])
    }

    @Test("the first one kept puts the ones of whoever was here before away")
    func overAnothers() {
        leave(open("before"), chat, other)
        leave(open("me"), thread)
        #expect(kept() == [thread])
        #expect(written()?["person"] as? String == "me")
    }

    @Test("they take nothing from a list the person before had open")
    func personBefore() {
        let places = open()
        let theirs = places.visit(chat)
        places.opened("pat", ["c"])
        places.keep(theirs, .at(at("m")))
        #expect(kept() == [])
    }

    @Test("they go with the conversation the person lost, its threads too, and only them")
    func lost() {
        let places = open()
        leave(places, chat, thread, other)
        let still = [places.visit(chat), places.visit(thread)]
        places.forget("c")
        for visit in still { places.keep(visit, .at(at("m"))) }
        #expect(kept() == [other])
        // Let in again, it is a conversation like the others.
        leave(places, chat)
        #expect(kept() == [other, chat])
    }

    @Test("they go when the app opens and the conversation was lost meanwhile")
    func lostMeanwhile() {
        leave(open(), chat, thread, other)
        open().opened("me", ["d"])
        #expect(kept() == [other])
    }

    @Test("they give way to a notice, there and in its thread alone")
    func notice() {
        let places = open()
        let another = ReadingPlaces.name("c", thread: "another")
        leave(places, chat, thread, another, other)
        places.notice("c", thread: "root")
        #expect(kept() == [another, other])
        leave(places, thread)
        places.notice("c", thread: nil)
        #expect(kept() == [another, other, thread])
    }

    @Test("they don't come back from a list that closes as the notice opens another")
    func noticeOverAnOpenList() {
        let places = open()
        let before = places.visit(chat)
        places.notice("c", thread: nil)
        let after = places.visit(chat)
        places.keep(before, .at(at("old")))
        #expect(places.of(chat) == nil)
        places.keep(after, .at(at("new")))
        #expect(places.of(chat) == at("new"))
    }

    @Test("they all go when the phone is signed out, and none comes after")
    func signedOut() {
        let places = open()
        leave(places, chat, other)
        let still = places.visit(chat)
        places.left()
        #expect(phone.files[s] == nil)
        places.keep(still, .at(at("late")))
        leave(places, other)
        #expect(phone.files[s] == nil && places.of(chat) == nil)
        // Someone signs in on the same line.
        places.opened("me", ["c"])
        places.keep(still, .at(at("late")))
        #expect(phone.files[s] == nil)
        leave(places, chat)
        #expect(kept() == [chat])
    }

    @Test("they don't come back to a server that was forgotten with a list still open")
    func forgotten() {
        let places = open()
        let still = places.visit(chat)
        ReadingPlaces.erase(s)
        phone.files = [:]
        places.keep(still, .at(at("late")))
        #expect(phone.files.isEmpty)
        places.opened("me", ["c"])
        leave(places, chat)
        #expect(phone.files.isEmpty)
        places.forget("c")
        #expect(phone.files.isEmpty)
        // The same server, added again.
        leave(open(), chat)
        #expect(kept() == [chat])
    }

    @Test("there are none in a file that has something else", arguments: [
        "", "\"no\"", #"{"places":[{"name":"chat/c","place":{"at":1,"id":"m","offset":0}}]}"#, #"{"person":"me","places":{"chat/c":{}}}"#,
        #"{"person":"me","places":[{"name":"chat/c","place":{"at":1,"id":"m"}}]}"#, #"{"person":"me","places":[{"name":"chat/c","place":{"at":1,"id":7,"offset":0}}]}"#,
    ])
    func broken(file: String) {
        phone.files[s] = Data(file.utf8)
        #expect(open().of(chat) == nil)
    }
}
