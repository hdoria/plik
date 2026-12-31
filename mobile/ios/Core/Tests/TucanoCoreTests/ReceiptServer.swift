import Foundation
@testable import TucanoCore

/// A server that keeps a receipt of what each id made, as PostgreSQL's does, or one from before them.
@MainActor
final class ReceiptServer: WikiServer {
    struct Failure: CodedFailure, Equatable {
        let why: String
        var code: String?
        var offline: Bool { why == "offline" }
    }
    enum Fate { case lost, refused, failed }
    private(set) var calls: [ServerCall] = []
    var made: [String] = []
    var knowsIds = true
    /// While it is set, answers wait: what was asked is done already.
    var holds = false
    /// What becomes of the next ones, in order: made with the answer lost, or refused with nothing made.
    var next: [Fate] = []
    private var receipts: [JSON: (content: ServerCall, made: String)] = [:]
    private var count = 0

    var ids: [JSON?] { calls.map { $0.params["clientId"] } }

    func request(_ call: ServerCall) async throws -> JSON? {
        calls.append(call)
        await Task.yield()
        let fate = next.isEmpty ? nil : next.removeFirst()
        if fate == .refused { throw Failure(why: "no room") }
        let id = call.params["clientId"] ?? .null
        let content = ServerCall(call.method, call.params.filter { $0.key != "clientId" })
        let item: String
        if knowsIds, let before = receipts[id] {
            item = before.made
            if before.content != content { throw Failure(why: "another content", code: "conflict") }
            if !made.contains(before.made) { throw Failure(why: "gone", code: "not-found") }
        } else {
            count += 1
            item = "item-\(count)"
            made.append(item)
            receipts[id] = (content, item)
        }
        while holds { await Task.yield() }
        if fate == .lost { throw Failure(why: "offline") }
        if fate == .failed { throw Failure(why: "it broke", code: "failed") }
        return .object(["id": .string(item)])
    }
}
