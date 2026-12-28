import SwiftUI
import TucanoCore

extension View {
    /// Tells `standing` what this is in a list with, so a tap meant for the one that was in its place decides nothing.
    func stands(_ standing: Binding<Standing>, among: String) -> some View {
        onChange(of: among, initial: true) { standing.wrappedValue.seen(among, at: ProcessInfo.processInfo.systemUptime) }
    }

    /// Tells `place` where this ends, for a card over the field: it goes up and down with all that is under it, as the line
    /// of a reply that failed, a photo taken out or the keyboard. It hears of it as it is laid out, not at the next drawing:
    /// the tap may be waiting.
    func ends(_ place: Binding<Standing>) -> some View {
        onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY.rounded() } action: { place.wrappedValue.seen("\($0)", at: ProcessInfo.processInfo.systemUptime) }
    }
}

extension Standing {
    /// Whether a tap now was meant for what is on screen; one that was not is said to have done nothing.
    @MainActor func takes(_ store: Store, place: Standing? = nil) -> Bool {
        if takes(at: ProcessInfo.processInfo.systemUptime, place: place) { return true }
        store.tellIgnoredTap()
        return false
    }
}

extension Store {
    /// Of a tap that was not meant for what is on screen, and so did nothing.
    func tellIgnoredTap() {
        tell(String(localized: "Toque ignorado: o cartão tinha acabado de aparecer ou de mudar de lugar. Confira e toque de novo."), well: false, lost: true)
    }
}
