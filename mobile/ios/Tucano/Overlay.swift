import SwiftUI
import TucanoCore
import UIKit

/// What didn't go through, said in a banner on a window of its own, above the app's: an alert of
/// the tabs' can't show while a sheet is up, and most of what fails happens in one.
struct ProblemWindow: UIViewRepresentable {
    let store: Store

    func makeUIView(context: Context) -> Anchor { Anchor(store: store) }
    func updateUIView(_ view: Anchor, context: Context) {}

    /// Puts the window up once it's in a scene, and takes it down when it leaves (another server).
    final class Anchor: UIView {
        private let store: Store
        private var overlay: PassThroughWindow?

        init(store: Store) {
            self.store = store
            super.init(frame: .zero)
            isUserInteractionEnabled = false
        }
        required init?(coder: NSCoder) { nil }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard let scene = window?.windowScene else {
                overlay?.isHidden = true
                overlay = nil
                return
            }
            guard overlay == nil else { return }
            let w = PassThroughWindow(windowScene: scene)
            w.windowLevel = .normal + 1
            let host = UIHostingController(rootView: ProblemBanner(window: w).environment(store))
            host.view.backgroundColor = .clear
            w.rootViewController = host
            w.isHidden = false
            overlay = w
        }
    }
}

/// Lets every touch through but the banner's, and those that come to its place just after it is gone: it goes at the first
/// tap on its ✕, or by itself, and the second one of a double tap was not meant for what was under it.
final class PassThroughWindow: UIWindow {
    /// Its frame, as the banner reports it: the last one it had, once it is gone.
    var banner: CGRect = .zero
    private var under = Standing()

    /// What is under the banner is on screen only while the banner is not.
    func shows(banner up: Bool) {
        if up { under = Standing() } else { under.seen("", at: ProcessInfo.processInfo.systemUptime) }
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard banner.contains(point), !under.takes(at: ProcessInfo.processInfo.systemUptime) else { return nil }
        return super.hitTest(point, with: event)
    }
}

private struct ProblemBanner: View {
    weak var window: PassThroughWindow?
    @Environment(Store.self) private var store
    @AppStorage("appearance") private var appearance = "system"
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        VStack {
            if let p = store.problem {
                HStack(alignment: .top, spacing: size.isAccessibilitySize ? 6 : 10) {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Theme.danger)
                    Text(p).font(.subheadline).foregroundStyle(Theme.text).fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: size.isAccessibilitySize ? .infinity : nil, alignment: .leading)
                    // The space around it goes to the text when the text is that large.
                    if !size.isAccessibilitySize { Spacer(minLength: 0) }
                    Button { store.problem = nil } label: {
                        Image(systemName: "xmark").font(.caption.weight(.bold)).foregroundStyle(Theme.text3).frame(minWidth: 28, minHeight: 28)
                    }
                    .accessibilityLabel("Fechar")
                }
                .padding(.leading, 14).padding(.trailing, 6).padding(.vertical, 10)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Theme.danger.opacity(0.35), lineWidth: 1))
                .shadow(color: .black.opacity(0.12), radius: 12, y: 6)
                .padding(.horizontal, 12).padding(.top, 4)
                // Where it stays, and not where it is on its way out.
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { if store.problem != nil { window?.banner = $0 } }
                .transition(.move(edge: .top).combined(with: .opacity))
                .gesture(DragGesture(minimumDistance: 10).onEnded { if $0.translation.height < 0 { store.problem = nil } })
                .task(id: p) {
                    UINotificationFeedbackGenerator().notificationOccurred(.error)
                    UIAccessibility.post(notification: .announcement, argument: p)
                    try? await Task.sleep(nanoseconds: 7_000_000_000)
                    if store.problem == p { store.problem = nil }
                }
            }
            Spacer()
        }
        .onChange(of: store.problem != nil, initial: true) { window?.shows(banner: store.problem != nil) }
        .animation(.spring(duration: 0.35), value: store.problem)
        .environment(\.locale, Spoken.shared.locale)
        .preferredColorScheme(appearance == "dark" ? .dark : appearance == "light" ? .light : nil)
    }
}
