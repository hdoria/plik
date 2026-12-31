import SwiftUI
import TucanoCore
import UIKit

extension View {
    /// Tells `standing` what this is in a list with, so a tap meant for the one that was in its place decides nothing. Nor
    /// does one meant for the screen that was over this one: that may go by itself, and this was there all along, unseen.
    func stands(_ standing: Binding<Standing>, among: String) -> some View { modifier(Stands(standing: standing, among: among)) }

    /// A screen of a tab: as it comes up, and once it is gone, what is under the finger is another one. It says so, and not
    /// the cards: one also appears when a list scrolls to it, and nothing was over it then. What a screen presents has nothing
    /// to say: `InSight` sees it.
    func countsAsScreen() -> some View { modifier(CountsAsScreen()) }

    /// Tells `place` where this ends, for a card over the field: it goes up and down with all that is under it, as the line
    /// of a reply that failed, a photo taken out or the keyboard. It hears of it as it is laid out, not at the next drawing:
    /// the tap may be waiting.
    func ends(_ place: Binding<Standing>) -> some View {
        onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY.rounded() } action: { place.wrappedValue.seen("\($0)", at: ProcessInfo.processInfo.systemUptime) }
    }
}

private struct Stands: ViewModifier {
    @Binding var standing: Standing
    let among: String
    @Environment(\.tabShown) private var tabShown // the tabs behind this one stay on screen, unseen (Root.swift)
    @Environment(\.screenChanges) private var screenChanges

    func body(content: Content) -> some View {
        content
            .onChange(of: among, initial: true) { standing.seen(among, at: ProcessInfo.processInfo.systemUptime) }
            .onChange(of: tabShown) { standing.uncovered(at: ProcessInfo.processInfo.systemUptime) }
            .onChange(of: screenChanges.count) { standing.uncovered(at: ProcessInfo.processInfo.systemUptime) }
    }
}

private struct CountsAsScreen: ViewModifier {
    @Environment(\.screenChanges) private var screenChanges

    func body(content: Content) -> some View {
        content.onAppear { screenChanges.oneMore() }.onDisappear { screenChanges.oneMore() }
    }
}

/// How many times what is under the finger may have become another screen: in this tab (Root.swift), and with what covers
/// all the app (Home.swift).
struct ScreenChanges {
    var count = 0
    var inTab: Binding<Int>?
    @MainActor func oneMore() { inTab?.wrappedValue += 1 }
}

extension EnvironmentValues {
    @Entry var screenChanges = ScreenChanges()
}

/// Since when what is on screen is in sight, whatever was over it: another app, or what a screen presents, as a sheet, a
/// question, the photos or the files. None of those tells the screen anything, neither as it comes up nor once it is gone, and
/// the phone's own ones take no word from the app. So none has to be told of here: this looks at what is up, each time the
/// app is about to wait for the next thing to happen, which is also right after an animation ends, and at each tap that asks.
/// The menu of a message is one of them: the phone presents it too. The notice on top is not, and keeps its own place for a
/// moment (Overlay.swift).
@MainActor final class InSight {
    static let shared = InSight()
    private var sight = Sight()

    /// From the app's start. It looks last: what else is done before the app waits may put a window up, or take one down.
    func start() {
        let look = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, true, .max) { _, _ in
            MainActor.assumeIsolated { InSight.shared.look() }
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), look, .commonModes)
    }

    func takes(at now: TimeInterval) -> Bool {
        look() // the tap may have come together with what it has to know
        return sight.takes(at: now)
    }

    private func look() {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let up = scenes.flatMap(\.windows).compactMap(\.rootViewController).flatMap { root in
            sequence(first: root, next: { $0.presentedViewController }).dropFirst()
        }
        let over = Over(app: UIApplication.shared.applicationState.rawValue, windows: up.map { Over.Window($0, leaving: $0.isBeingDismissed) })
        sight.seen(over, at: ProcessInfo.processInfo.systemUptime)
    }
}

extension Standing {
    /// Whether a tap now was meant for what is on screen; one that was not is said to have done nothing.
    @MainActor func takes(_ store: Store, place: Standing? = nil) -> Bool {
        let now = ProcessInfo.processInfo.systemUptime
        if takes(at: now, place: place), InSight.shared.takes(at: now) { return true }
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
