import SwiftUI
import TucanoCore

extension View {
    /// Tells `standing` what this is in a list with, so a tap meant for the one that was in its place decides nothing.
    func stands(_ standing: Binding<Standing>, among: String) -> some View {
        onChange(of: among, initial: true) { standing.wrappedValue.seen(among, at: ProcessInfo.processInfo.systemUptime) }
    }
}

extension Standing {
    /// Whether a tap now was meant for what is on screen; one that was not is said to have done nothing.
    @MainActor func takes(_ store: Store) -> Bool {
        if takes(at: ProcessInfo.processInfo.systemUptime) { return true }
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
