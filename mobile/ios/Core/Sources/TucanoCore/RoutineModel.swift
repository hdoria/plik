import Foundation

/// What to say under the picker of a routine's model, with the model's name or the subscription's.
public enum RoutineModelNote: Equatable, Sendable {
    case own, gone(String), unknown(String), notConnected, `private`(String), signedOut(String), notYours
}

/// The model of a routine, in its form, as the page has it (src/renderer/src/components/RoutineModel.tsx): only those of
/// what its agent answers through. Nil when there is nothing to pick: a server from before this, or nothing that answers.
/// (RoutineModel.ts)
public struct RoutineModels: Equatable, Sendable {
    /// One line of the picker.
    public struct Entry: Identifiable, Equatable, Sendable {
        public let id: String? // the model's, and nil for the agent's
        public let name: String
        public let gone: Bool // what the routine has, and its agent can't use now

        init(_ id: String?, _ name: String, gone: Bool = false) { self.id = id; self.name = name; self.gone = gone }
    }

    /// The agent's first, by the name of the model it has now, or empty.
    public let entries: [Entry]
    public let note: RoutineModelNote?

    /// `ai`: what the routine's agent answers through, nil for the installation's default. `model`: the routine's, nil for
    /// its agent's. `manages`: whether this person manages agents, and so picks models.
    public init?(_ catalog: AiCatalog, _ options: AiOptions?, ai: AiChoice?, model: String?, manages: Bool) {
        // They may only go back to the agent's.
        guard manages else {
            guard let model else { return nil }
            entries = [Entry(nil, ""), Entry(model, catalog.name(of: model))]
            note = .notYours
            return
        }
        guard let options, options.routines || model != nil else { return nil }
        let route = ai ?? options.standard
        let through = route.flatMap { catalog.providers[$0.provider] }
        let listed = (route?.account == nil ? through?.key : through?.account) ?? []
        if listed.isEmpty && model == nil { return nil }
        var lines = [Entry(nil, route.map { catalog.name(of: $0.model) } ?? "")]
        var without: RoutineModelNote?
        if let model, !listed.contains(where: { $0.id == model }) {
            // One that this app doesn't list may be newer than it.
            let known = catalog.providers.values.contains { p in (p.key + p.account).contains { $0.id == model } }
            let name = catalog.name(of: model)
            lines.append(Entry(model, name, gone: known))
            without = known ? .gone(name) : .unknown(name)
        }
        entries = lines + listed.map { Entry($0.id, $0.name) }
        note = route.flatMap { Self.blocked(options, $0) } ?? without ?? (model == nil ? nil : .own)
    }

    /// Why nothing would run this routine, whichever the model. It runs for whoever saves it.
    private static func blocked(_ options: AiOptions, _ route: AiChoice) -> RoutineModelNote? {
        guard let account = options.accounts.first(where: { $0.id == route.account }) else {
            return route.account == nil && options.providers.contains(route.provider) ? nil : .notConnected
        }
        if account.answers == "nobody" || (account.answers != "everyone" && !account.mine) { return .private(account.name) }
        return account.signedOut ? .signedOut(account.name) : nil
    }
}

/// What a routine's run that ended used (`Message.ranWith`): the models it called, in order.
public struct RunModels: Hashable, Sendable {
    public let models: [String]
    public let unknown: Bool // nobody kept which

    /// Nil while it waits or runs, for any other message, and from a server from before this.
    public init?(_ json: JSON?) {
        guard case .array(let all)? = json?["models"] else { return nil }
        models = all.compactMap(\.text)
        unknown = models.isEmpty && json?["unknown"] == .bool(true)
    }

    /// As the server would send it, for what the phone keeps.
    public var kept: [String: Any] { unknown ? ["models": models, "unknown": true] : ["models": models] }
}
