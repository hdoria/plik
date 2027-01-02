import SwiftUI
import TucanoCore

// What every form sheet does the same way: a save that shows it's going (and can't go twice), and
// changes not thrown away by a swipe or a tap on Cancel without asking.

/// A form's confirming button in the toolbar: a spinner while the save goes, so a second tap can't
/// send it twice and the sheet stays until the server said yes.
struct SavingButton: View {
    let title: LocalizedStringKey
    let busy: Bool
    var disabled = false
    let action: () -> Void

    init(_ title: LocalizedStringKey, busy: Bool, disabled: Bool = false, action: @escaping () -> Void) {
        self.title = title
        self.busy = busy
        self.disabled = disabled
        self.action = action
    }

    var body: some View {
        if busy {
            ProgressView()
        } else {
            Button(title, action: action).disabled(disabled).fontWeight(.semibold)
        }
    }
}

/// "Cancelar" on a form, and the swipe down: with changes not saved, the swipe waits and Cancel asks
/// before throwing them away. While a save goes, neither closes the sheet (its answer shows there).
/// A routine's webhook holds them the same way, for its answer and for a secret nobody copied.
struct DiscardGuard: ViewModifier {
    let cancel: LocalizedStringKey
    let dirty: Bool
    var busy = false
    var webhook: RoutineWebhookShelf?
    var discarded: () -> Void = {}
    @Environment(\.dismiss) private var dismiss
    @State private var asking = false

    private var held: Bool { busy || webhook?.waiting == true }
    private var uncopied: Bool { webhook?.uncopied == true }

    func body(content: Content) -> some View {
        content
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(cancel) {
                        if held { return }
                        if dirty || uncopied { asking = true } else { dismiss() }
                    }
                    .disabled(held)
                }
            }
            .interactiveDismissDisabled(dirty || uncopied || held)
            .confirmationDialog(question, isPresented: $asking, titleVisibility: .visible) {
                Button(dirty ? "Descartar" : "Fechar mesmo assim", role: .destructive) { discarded(); dismiss() }
                Button(dirty ? "Continuar editando" : "Voltar", role: .cancel) {}
            } message: {
                if uncopied { Text.lostSecret }
            }
            .onChange(of: dirty || uncopied) { if !$1 { asking = false } } // what it asked about is gone, as when the access is lost
    }

    private var question: LocalizedStringKey { dirty ? "Descartar as mudanças?" : "Fechar sem copiar o segredo?" }
}

/// The title of a sheet. The top shortens it so that both its buttons stay whole, and larger text leaves it little room:
/// when it is cut there, all of it is under the top, or, when it `scrolls`, where the form has its `WholeTitle`. With the
/// normal size of text the top is the system's own.
private struct SheetTitle: ViewModifier {
    let title: String
    let scrolls: Bool
    @Environment(\.dynamicTypeSize) private var chosen
    @State private var cut = false
    @State private var height: CGFloat = 0

    func body(content: Content) -> some View {
        let large = chosen > .large
        content
            .environment(\.cutTitle, large && cut ? title : nil)
            .safeAreaInset(edge: .top, spacing: 0) {
                if large && cut && !scrolls {
                    ViewThatFits(in: .vertical) {
                        fullTitle
                        ScrollView { fullTitle }
                    }
                    .frame(maxHeight: height / 3)
                    .background(Theme.bg)
                }
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if large {
                    ToolbarItem(placement: .principal) {
                        ViewThatFits(in: .horizontal) {
                            Text(verbatim: title).onAppear { cut = false }
                            Text(verbatim: title).onAppear { cut = true }
                        }
                        .font(.headline).lineLimit(1).accessibilityAddTraits(.isHeader)
                    }
                }
            }
    }

    private var fullTitle: some View {
        TitleInFull(title: title).padding(.horizontal, 20).padding(.top, 4).padding(.bottom, 12)
    }
}

/// The words the top cut. VoiceOver already says them whole there, so it doesn't stop here to say them again.
private struct TitleInFull: View {
    let title: String

    var body: some View {
        Text(verbatim: title).font(.headline).foregroundStyle(Theme.text)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityHidden(true)
    }
}

/// The title of the form it is the first thing in (`formTitle`), whole, when the top has no room for it.
struct WholeTitle: View {
    @Environment(\.cutTitle) private var title

    var body: some View {
        if let title { TitleInFull(title: title).listRowBackground(Color.clear) }
    }
}

private struct CutTitleKey: EnvironmentKey { static let defaultValue: String? = nil }

private extension EnvironmentValues {
    /// The form's title, while the top shows only its start.
    var cutTitle: String? {
        get { self[CutTitleKey.self] }
        set { self[CutTitleKey.self] = newValue }
    }
}

extension View {
    /// The title at the top of a sheet, said whole under it when it is cut.
    func sheetTitle(_ title: String) -> some View { modifier(SheetTitle(title: title, scrolls: false)) }

    /// The title at the top of a form about something with a name, for `WholeTitle` to say when it is cut: a name as long
    /// as someone wrote it goes up with the form, over the keyboard too.
    func formTitle(_ title: String) -> some View { modifier(SheetTitle(title: title, scrolls: true)) }

    /// The form's Cancel button and its swipe down, guarded (DiscardGuard).
    func discardGuard(_ cancel: LocalizedStringKey = "Cancelar", dirty: Bool, busy: Bool = false, webhook: RoutineWebhookShelf? = nil, discarded: @escaping () -> Void = {}) -> some View {
        modifier(DiscardGuard(cancel: cancel, dirty: dirty, busy: busy, webhook: webhook, discarded: discarded))
    }
}
