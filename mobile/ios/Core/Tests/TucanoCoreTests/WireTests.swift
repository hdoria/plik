import Foundation
import Testing
@testable import TucanoCore

@Suite("The server's stream")
struct WireTests {
    @Test("joins lines into events, as the server writes them")
    func sse() {
        var p = SSEParser()
        #expect(p.feed("event: hello") == nil)
        #expect(p.feed("data: 9f0c-client") == nil)
        let hello = p.feed("")
        #expect(hello?.event == "hello" && hello?.data == "9f0c-client")
        #expect(p.feed(": a comment the server used to send") == nil)
        #expect(p.feed("") == nil)
        _ = p.feed("data: {\"id\":1}")
        #expect(p.feed("")?.event == "message")
    }

    @Test("reads a response, an error, an event and a notification")
    func incoming() throws {
        if case .hello(let c)? = Incoming.parse(event: "hello", data: "abc") { #expect(c == "abc") } else { Issue.record("hello") }
        if case .ping? = Incoming.parse(event: "ping", data: "") {} else { Issue.record("ping") }
        if case .response(let id, let result, let error, _)? = Incoming.parse(event: "message", data: #"{"id":7,"result":{"ok":true}}"#) {
            #expect(id == 7 && error == nil && result == .object(["ok": .bool(true)]))
        } else { Issue.record("response") }
        if case .response(_, _, let error, let code)? = Incoming.parse(event: "message", data: #"{"id":8,"error":"Não pode"}"#) { #expect(error == "Não pode" && code == nil) } else { Issue.record("error") }
        if case .response(_, _, let error, let code)? = Incoming.parse(event: "message", data: #"{"id":8,"error":"Já existe","code":"name-taken"}"#) { #expect(error == "Já existe" && code == "name-taken") } else { Issue.record("code") }
        let msg = #"{"event":{"type":"message","message":{"id":"m1","conversationId":"c1","author":{"kind":"agent","id":"a1"},"text":"Oi","at":1700000000000,"newField":42}}}"#
        if case .event(.message(let m))? = Incoming.parse(event: "message", data: msg) {
            #expect(m.author == .agent("a1") && m.text == "Oi")
        } else { Issue.record("message event") }
        if case .notify(let title, let body, let conv)? = Incoming.parse(event: "message", data: #"{"notify":{"title":"Leo terminou","body":"ok","conversationId":"c1"}}"#) {
            #expect(title == "Leo terminou" && body == "ok" && conv == "c1")
        } else { Issue.record("notify") }
        if case .event(.other(let t))? = Incoming.parse(event: "message", data: #"{"event":{"type":"something_new","x":1}}"#) { #expect(t == "something_new") } else { Issue.record("other") }
        #expect(Incoming.parse(event: "message", data: "not json") == nil)
    }

    @Test("reads any value as words")
    func plain() throws {
        let words = try [#"["x","y"]"#, "3", "false"].map { try JSONDecoder().decode(JSON.self, from: Data($0.utf8)).plain }
        #expect(words == ["x, y", "3", "não"])
    }
}

@Suite("Replies and pages, as blocks")
struct MarkdownTests {
    @Test("headings, lists, quotes, code and tables")
    func blocks() {
        let md = "# Título\n\nUm **parágrafo**\nem duas linhas.\n\n- um\n- dois\n1. primeiro\n> citação\n\n```swift\nlet x = 1\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n---"
        #expect(Markdown.blocks(md) == [
            .heading(level: 1, text: "Título"),
            .paragraph("Um **parágrafo**\nem duas linhas."),
            .bullet("um", number: nil), .bullet("dois", number: nil), .bullet("primeiro", number: 1),
            .quote("citação"),
            .code("let x = 1", language: "swift"),
            .table([["a", "b"], ["1", "2"]]),
            .rule,
        ])
    }

    @Test("wiki links become links the app opens")
    func wikiLinks() {
        #expect(Markdown.wikiLinks("Fale com [[Rogério]] da [[Construtora Alpha|Alpha]].") == "Fale com [Rogério](tucano-wiki:Rog%C3%A9rio) da [Alpha](tucano-wiki:Construtora%20Alpha).")
    }
}
