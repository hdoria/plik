import Foundation

/// Why the upkeep of the wiki isn't this person's: their access to the server ended, or they don't administer. The upkeep
/// is to have a source read again, run the review, ignore what it found and write the model. Everyone reads all of it.
public enum NoWikiUpkeep: Sendable {
    case signedOut, member

    /// nil: it is theirs. The server decides in the end, by the same rule (src/core/postgres/wiki-review.ts,
    /// wiki-sources.ts and wiki-curation.ts). The access comes first: without it the app forgets the people, and nobody
    /// seems to administer.
    public static func of(signedOut: Bool, admin: Bool) -> NoWikiUpkeep? {
        if signedOut { return .signedOut }
        return admin ? nil : .member
    }
}

/// How the wiki's model is on the screen: a field, text to read, or text that this person wrote and can no longer save.
public enum WikiModelShown: Sendable {
    case write, read, unsaved

    /// `changed`: the text isn't the one the server has.
    public init(_ no: NoWikiUpkeep?, changed: Bool) {
        self = no == nil ? .write : changed ? .unsaved : .read
    }
}
