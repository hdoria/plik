/// A notice given to the phone, about a conversation this person may lose meanwhile. Taking out the ones on show doesn't
/// reach one that isn't there yet, so each looks at itself: before it goes, as soon as it went, and once it is on show.
public enum Notice {
    /// How long the phone may take to show what it was given: until then, what lists its notices doesn't have it.
    public static let shown = Duration.seconds(2)

    @MainActor
    public static func give(
        lost: () -> Bool, _ give: () async -> Void, take: () async -> Void,
        shown: () async -> Void = { try? await Task.sleep(for: Notice.shown) }
    ) async {
        if lost() { return }
        await give()
        if lost() { await take() }
        await shown()
        if lost() { await take() }
    }
}
