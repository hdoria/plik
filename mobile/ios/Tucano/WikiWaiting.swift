import SwiftUI
import TucanoCore

/// The changes proposed to the wiki that wait, for whoever decides them: each opens to be read whole and decided, and the
/// ones that aren't listed are in the wiki. A touch here decides nothing.
struct WikiWaitingCard: View {
    let wiki: WaitingWiki
    @Environment(Store.self) private var store

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                IconTile(systemImage: "book.fill", size: 34).accessibilityHidden(true)
                Text("Mudanças na wiki esperando você · \(wiki.total)").textStyle(.body, .bold).foregroundStyle(Theme.text)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.bottom, 6)
            ForEach(wiki.newest) { c in
                Button { store.go(.wikiChange(c.id, waiting: true)) } label: { row(c) }
                    .buttonStyle(.plain)
                    .accessibilityLabel(spoken(c))
            }
            if wiki.others > 0 {
                Button { store.go(.wikiChanges) } label: {
                    Text("Ver mais \(wiki.others) na wiki").textStyle(.body, .semibold).foregroundStyle(Theme.actionText)
                        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func row(_ c: WaitingWikiChange) -> some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(pages(c)).textStyle(.body, .semibold).foregroundStyle(Theme.text)
                if let since = since(c) { Text(since).textStyle(.note, .semibold).foregroundStyle(Theme.warn) }
                Text(about(c).joined(separator: " · ")).textStyle(.note).foregroundStyle(Theme.text2)
            }
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(Theme.text3)
        }
        .padding(.vertical, 8)
        .frame(minHeight: 48)
        .contentShape(Rectangle())
    }

    /// A change as VoiceOver says it, all in one. Apart from `body`, where the compiler took long to check it.
    private func spoken(_ c: WaitingWikiChange) -> String {
        let first = [pages(c), since(c)].compactMap(\.self)
        return (first + about(c)).joined(separator: ". ")
    }
    private func pages(_ c: WaitingWikiChange) -> String {
        let titles = c.pages.isEmpty ? String(localized: "Mudança") : c.pages.joined(separator: ", ")
        return c.more > 0 ? String(localized: "\(titles) e mais \(c.more)") : titles
    }
    private func since(_ c: WaitingWikiChange) -> String? { c.conflict ? String(localized: "A página mudou depois") : nil }
    private func about(_ c: WaitingWikiChange) -> [String] { (c.source.map { [String(localized: "De: \($0)")] } ?? []) + [When.ago(c.at)] }
}
