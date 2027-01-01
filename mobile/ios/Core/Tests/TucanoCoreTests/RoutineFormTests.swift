import Foundation
import Testing
@testable import TucanoCore

private let noon = 43_200_000 // 12:00 UTC, 9:00 on the phone

private func json(_ text: String) throws -> JSON { try JSONDecoder().decode(JSON.self, from: Data(text.utf8)) }
private func routine(_ more: String = "{}") throws -> Routine {
    guard case .object(var o) = try json(#"{"id":"r","name":"Morning","agentId":"a","conversationId":"c","prompt":"Sum up","enabled":true,"schedule":{"days":[1,2],"time":"12:00"},"nextAt":\#(noon)}"#),
          case .object(let changes) = try json(more) else { throw CancellationError() }
    o.merge(changes) { $1 }
    return try JSON.object(o).decode(Routine.self)
}
private func fields(_ change: (inout RoutineFields) -> Void = { _ in }) -> RoutineFields {
    var f = RoutineFields()
    (f.name, f.agentId, f.prompt) = (" Morning ", "a", "Sum up")
    change(&f)
    return f
}
/// The phone is three hours behind UTC.
private func form(_ existing: Routine? = nil, start: RoutineFields? = nil) -> RoutineForm { RoutineForm(existing, start: start, phoneOffset: -180) }
private func isChannel(_ id: String) -> Bool { id == "c" }

/// A routine open in its form, with the phone's list as it was then, and what a save by the list of `now` sends.
private struct Opening {
    let was: Routine, form: RoutineForm, start: RoutineFields
    init(_ was: Routine, _ list: [Routine] = []) {
        self.was = was
        start = TucanoCoreTests.form(was).opened(firstAgent: "z", isChannel: isChannel, routines: list)
        form = TucanoCoreTests.form(was, start: start)
    }
    func sent(_ now: [Routine] = [], _ change: (inout RoutineFields) -> Void = { _ in }) -> [String: JSON] {
        var f = start
        change(&f)
        return form.routine(f, in: was.conversationId, by: form.clock(now))
    }
}
/// What the form had as it opened, and what someone's phone knew of the server's clock then and by now.
struct Untouched: Sendable { let more: String; var then = false; var now = false }

@Suite("What a routine sends up")
struct RoutineSentTests {
    @Test func aNewOneGoesWithNoIdAndItsNameWithoutTheSpacesAroundIt() throws {
        #expect(try JSON.object(form().routine(fields(), in: "dm-a", by: form().clock([])))
            == json(#"{"name":"Morning","agentId":"a","conversationId":"dm-a","prompt":"Sum up","enabled":true,"schedule":{"days":[1,2,3,4,5],"time":"09:00"}}"#))
        let off = form().routine(fields { $0.once = true; $0.enabled = false }, in: "dm-a", by: form().clock([]))
        #expect(off["enabled"] == .bool(false))
        #expect(try off["schedule"] == json(#"{"days":[1,2,3,4,5],"time":"09:00","once":true}"#))
    }

    @Test func theTimeGoesOnTheServersClockWhichAnyRoutineOnItTells() throws {
        let onUTC = [try routine(#"{"enabled":false,"nextAt":60000}"#), try routine(#"{"trigger":{"kind":"poll"},"nextAt":60000}"#), try routine()]
        #expect(try form().routine(fields(), in: "c", by: form().clock(onUTC))["schedule"] == json(#"{"days":[1,2,3,4,5],"time":"12:00"}"#))
        let late = fields { $0.time = 22 * 60; $0.days = [6, 1] }
        #expect(try form().routine(late, in: "c", by: form().clock(onUTC))["schedule"] == json(#"{"days":[0,2],"time":"01:00"}"#))
    }

    @Test func aChangedOneGoesWithItsIdAndWithWhetherItWasOnAndItsTimesAsItOpenedOnTheServersClock() throws {
        let open = Opening(try routine()), was = try json(#"{"days":[1,2],"time":"12:00"}"#)
        #expect(try JSON.object(open.sent { $0.prompt = "New" })
            == json(#"{"id":"r","name":"Morning","agentId":"a","conversationId":"c","prompt":"New","enabled":true,"schedule":{"days":[1,2],"time":"12:00"},"wasEnabled":true,"wasSchedule":{"days":[1,2],"time":"12:00"}}"#))
        let off = open.sent { $0.enabled = false }
        #expect(off["enabled"] == .bool(false) && off["wasEnabled"] == .bool(true) && off["schedule"] == was)
        let later = open.sent { $0.time = 10 * 60 }
        #expect(try later["schedule"] == json(#"{"days":[1,2],"time":"13:00"}"#))
        #expect(later["wasEnabled"] == .bool(true) && later["wasSchedule"] == was)
        let on = Opening(try routine(#"{"enabled":false,"nextAt":null}"#)).sent { $0.enabled = true }
        #expect(on["enabled"] == .bool(true) && on["wasEnabled"] == .bool(false) && on["schedule"] == was)
    }

    @Test func itsModelGoesOnlyWhenItWasPickedHereAndNullGoesBackToTheAgents() throws {
        let was = try routine(#"{"model":"luna"}"#), open = Opening(was)
        #expect(open.start.model == "luna")
        #expect(open.sent { $0.prompt = "New" }["model"] == nil)
        #expect(open.sent { $0.model = "terra" }["model"] == .string("terra"))
        #expect(open.sent { $0.model = nil }["model"] == JSON.null)
        #expect(form().routine(fields { $0.model = "terra" }, in: "c", by: form().clock([]))["model"] == .string("terra"))
        #expect(was.turned(false)["model"] == nil)
    }

    @Test func aNewOneSaysNothingOfHowItWas() {
        let start = form().opened(firstAgent: "a", isChannel: isChannel, routines: [])
        for by in [form(), form(start: start)] {
            #expect(by.routine(start, in: "c", by: by.clock([])).keys.sorted() == ["agentId", "conversationId", "enabled", "name", "prompt", "schedule"])
        }
    }

    /// A server three hours ahead: made again from the fields, each of these would be another schedule for it.
    @Test(arguments: [
        Untouched(more: #"{"enabled":false,"nextAt":null}"#, now: true), // nothing told the clock as it opened, and something does by now
        Untouched(more: #"{"enabled":false,"nextAt":null}"#, then: true), // the other way round
        Untouched(more: #"{"enabled":false,"nextAt":null}"#), // nothing tells the clock
        Untouched(more: #"{"schedule":{"days":[1,2],"time":"12:00","once":false}}"#),
        Untouched(more: #"{"schedule":{"days":[1,2],"time":"12:00","once":true}}"#),
        Untouched(more: #"{"schedule":{"days":[2,1],"time":"12:00"}}"#),
        Untouched(more: #"{"schedule":{"days":[2,1],"time":"01:30"},"nextAt":5400000}"#), // its day is another one here
    ])
    func withItsTimesNotTouchedTheyGoAsTheyCame(_ one: Untouched) throws {
        let was = try routine(one.more), other = try routine(#"{"id":"x"}"#)
        let open = Opening(was, one.then ? [other] : []), now = one.now ? [other] : []
        #expect(open.sent(now) { $0.name = "New" }["schedule"] == was.schedule)
        #expect(open.sent(now) { $0.time += 1 }["schedule"] != was.schedule)
        #expect(open.sent(now) { $0.days = [5] }["schedule"] != was.schedule)
        #expect(open.sent(now) { $0.once.toggle() }["schedule"] != was.schedule)
        // Turned on, its answer tells the clock, and there is nothing to put right.
        let answer = try json(#"{"id":"r","schedule":{"time":"12:00"},"nextAt":\#(noon)}"#), phones = ServerClock(offset: -180)
        var touched = open.start
        touched.time = 5
        #expect(open.form.moved(answer, by: phones, open.start) == nil)
        #expect(open.form.moved(answer, by: phones, touched) == ServerClock(offset: 0, savedID: "r"))
    }

    @Test func savedOnAClockThatWasNotTheOneTakenForTheServersItGoesOnceMoreUnderTheIdItGot() throws {
        let answer = try json(#"{"id":"new","schedule":{"days":[1],"time":"09:00"},"nextAt":32400000}"#) // the server is on UTC
        let moved = try #require(form().moved(answer, by: form().clock([]), fields()))
        #expect(moved == ServerClock(offset: 0, savedID: "new"))
        let again = form().routine(fields(), in: "c", by: moved)
        #expect(again["id"] == .string("new"))
        #expect(try again["schedule"] == json(#"{"days":[1,2,3,4,5],"time":"12:00"}"#))
        // The second time it is where it was picked.
        let settled = try json(#"{"id":"new","schedule":{"time":"12:00"},"nextAt":\#(noon)}"#)
        #expect(form().moved(settled, by: moved, fields()) == nil)
    }

    @Test func itGoesOnceWhenTheClockIsThePhonesOrNothingTellsIt() throws {
        for answer in [#"{"id":"n","schedule":{"time":"09:00"},"nextAt":\#(noon)}"#, #"{"id":"n","schedule":{"time":"09:00"},"nextAt":null}"#, "null"] {
            #expect(form().moved(try json(answer), by: form().clock([]), fields()) == nil)
        }
        #expect(form().moved(nil, by: form().clock([]), fields()) == nil)
        let other = try json(#"{"id":"n","schedule":{"time":"09:00"},"nextAt":60000}"#)
        #expect(form().moved(other, by: form().clock([]), fields()) != nil)
    }

    @Test(arguments: [
        #"{"schedule":{"days":[],"time":"08:00","date":"2027-01-05"}}"#, #"{"schedule":{"days":[],"time":"08:00","monthDay":5}}"#,
        #"{"schedule":{"days":[1],"time":"08:00","times":["08:00","18:00"]}}"#, #"{"schedule":null,"trigger":{"kind":"webhook","token":"k"}}"#,
        #"{"trigger":{"kind":"poll","connectorId":"gh","tool":"issues","args":{"state":"open"},"everyMinutes":15,"seen":["1"]}}"#,
        #"{"trigger":{"kind":"quiet","minutes":30,"fired":[1]}}"#,
    ])
    func whatAWeeklyTimeCannotSayStaysAsItWas(_ when: String) throws {
        let was = try routine(when), open = Opening(was), form = open.form
        var f = open.start
        (f.days, f.name) = ([], "Other")
        #expect(form.keepsSchedule)
        #expect(form.canSave(f))
        let r = form.routine(f, in: "c", by: form.clock([]))
        #expect(r["schedule"] == was.schedule)
        #expect(r["trigger"] == was.trigger)
        #expect(r["wasEnabled"] == .bool(true) && r["wasSchedule"] == was.schedule)
        #expect(form.moved(try json(#"{"id":"r","schedule":{"time":"08:00"},"nextAt":60000}"#), by: form.clock([]), f) == nil)
    }

    @Test func itsNextRunIsSaidOnlyWhileItIsOnSavedAndInTheForm() throws {
        let monthly = #""schedule":{"days":[],"time":"12:00","monthDay":5}"#
        let on = form(try routine("{\(monthly)}")), off = form(try routine("{\(monthly),\"enabled\":false}"))
        #expect(on.nextRun(fields()) == Double(noon))
        #expect(on.nextRun(fields { $0.enabled = false }) == nil)
        // Turned on in the form, it has none until it is saved, whatever it had before.
        #expect(off.nextRun(fields()) == nil)
        #expect(form().nextRun(fields()) == nil)
    }

    @Test func turnedOnOrOffItGoesWholeAndWithoutWhatItLacks() throws {
        #expect(try JSON.object(routine().turned(false))
            == json(#"{"id":"r","name":"Morning","agentId":"a","conversationId":"c","prompt":"Sum up","enabled":false,"schedule":{"days":[1,2],"time":"12:00"}}"#))
        let hook = try routine(#"{"schedule":null,"trigger":{"kind":"webhook"}}"#).turned(true)
        #expect(hook["enabled"] == .bool(true))
        #expect(try hook["trigger"] == json(#"{"kind":"webhook"}"#))
        #expect(!hook.keys.contains("schedule"))
        // The button does what it says, whatever the routine is by then.
        #expect(try routine().turned(false).keys.allSatisfy { !$0.hasPrefix("was") } && hook.keys.allSatisfy { !$0.hasPrefix("was") })
    }
}

@Suite("The form of a routine")
struct RoutineFormTests {
    @Test func aNewOneOpensOnTheFirstAgentAndOnWeekdaysAtNine() throws {
        var f = RoutineFields()
        f.agentId = "a"
        #expect(form().opened(firstAgent: "a", isChannel: isChannel, routines: [try routine()]) == f)
        #expect((f.place, f.time, f.days) == ("dm", 540, [1, 2, 3, 4, 5]))
        #expect(form().opened(firstAgent: nil, isChannel: isChannel, routines: []).agentId == "")
    }

    @Test func itOpensOnThePhonesClockWhereItPosts() throws {
        let f = form(try routine(#"{"schedule":{"days":[0,3],"time":"01:30","once":true},"nextAt":5400000}"#)).opened(firstAgent: "z", isChannel: isChannel, routines: [])
        #expect((f.name, f.agentId, f.place, f.prompt) == ("Morning", "a", "c", "Sum up"))
        #expect((f.enabled, f.once, f.time, f.days) == (true, true, 22 * 60 + 30, [2, 6]))
        #expect(form(try routine(#"{"conversationId":"dm-a"}"#)).opened(firstAgent: "z", isChannel: isChannel, routines: []).place == "dm")
    }

    @Test func itIsSavedWithANameAnAgentSomethingToAskAndADay() {
        #expect(form().canSave(fields()))
        for path in [\RoutineFields.name, \.agentId, \.prompt] { #expect(!form().canSave(fields { $0[keyPath: path] = path == \.agentId ? "" : " " })) }
        #expect(!form().canSave(fields { $0.days = [] }))
    }

    @Test func itPostsInTheChannelPickedAndStaysInItsOwnDirectConversationWhichMayBeSomeoneElses() throws {
        let theirs = form(try routine(#"{"conversationId":"dm-other"}"#))
        #expect(form().conversation(fields { $0.place = "c" }, isChannel: isChannel) == "c")
        #expect(form().conversation(fields(), isChannel: isChannel) == nil)
        #expect(theirs.conversation(fields(), isChannel: isChannel) == "dm-other")
        #expect(theirs.conversation(fields { $0.agentId = "b" }, isChannel: isChannel) == nil)
        #expect(form(try routine()).conversation(fields(), isChannel: isChannel) == nil) // it posted in a channel
    }
}
