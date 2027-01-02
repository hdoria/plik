import SwiftUI
import TucanoCore
import UIKit

/// An agent's face: the Tuca's toucan, its picture, its drawn character on a wash of its color, or
/// Tucano's own face (two eyes on its color). While it works, the character thinks and a ring turns.
/// Its name is written beside almost every one, and VoiceOver says it there: the face is only a drawing.
struct AgentFace: View {
    let agent: Agent?
    var size: CGFloat = 36
    var working = false
    var alone = false // its name isn't written beside it: VoiceOver says it

    var body: some View {
        ZStack {
            if agent?.kind == "tuca" {
                Image("Toucan").resizable().scaledToFill().scaleEffect(1.24)
            } else if let image = picture {
                Image(uiImage: image).resizable().scaledToFill()
            } else if let a = agent, a.avatar != nil {
                LinearGradient(colors: [tint.opacity(0.30), tint.opacity(0.10)], startPoint: .topLeading, endPoint: .bottomTrailing)
                DrawnAgent(agent: a, live: working && size >= 28, mood: working ? "thinking" : "idle").padding(size * 0.09)
            } else {
                LinearGradient(colors: [tint, tint.opacity(0.78)], startPoint: .topLeading, endPoint: .bottomTrailing)
                HStack(spacing: size * 0.16) { eye; eye }.offset(y: -size * 0.04)
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: size * 0.3, style: .continuous))
        .overlay { if working { WorkingRing(color: tint, corner: size * 0.36).padding(-4) } }
        .accessibilityElement() // of its own: a drawn character is hidden, and would leave the name on nothing
        .accessibilityLabel(agent?.name ?? String(localized: "Agente"))
        .accessibilityHidden(!alone)
    }

    private var tint: Color { Theme.agent(agent?.color ?? "graphite", custom: agent?.customColor) }

    private var eye: some View {
        RoundedRectangle(cornerRadius: size * 0.06, style: .continuous).fill(.white).frame(width: size * 0.13, height: size * 0.22)
    }

    private var picture: UIImage? { UIImage(dataURL: agent?.picture) }
}

extension UIImage {
    /// A picture that came inside its own address (data:image/…;base64,…), as the server keeps the ones of agents, people and the company.
    convenience init?(dataURL: String?) {
        guard let dataURL, let comma = dataURL.firstIndex(of: ","), let data = Data(base64Encoded: String(dataURL[dataURL.index(after: comma)...])) else { return nil }
        self.init(data: data)
    }
}

/// A ring that turns around whoever's working: the toucan's orange chasing the agent's color.
struct WorkingRing: View {
    var color: Color = Theme.accent
    var corner: CGFloat = 14
    var width: CGFloat = 2.5
    @State private var turn = false

    var body: some View {
        RoundedRectangle(cornerRadius: corner, style: .continuous)
            .strokeBorder(AngularGradient(colors: [Theme.accent, color, Theme.accent.opacity(0.1), Theme.accent], center: .center, angle: .degrees(turn ? 360 : 0)), lineWidth: width)
            .onAppear { withAnimation(.linear(duration: 1.6).repeatForever(autoreverses: false)) { turn = true } }
    }
}

/// Several faces, overlapping, as a group shows: a channel's members. Who they are is written beside them.
struct FaceStack: View {
    let agents: [Agent]
    var size: CGFloat = 26
    var max = 3
    var ring: Color = Theme.panel

    var body: some View {
        HStack(spacing: -size * 0.38) {
            ForEach(agents.prefix(max)) { a in
                AgentFace(agent: a, size: size)
                    .overlay(RoundedRectangle(cornerRadius: size * 0.3, style: .continuous).strokeBorder(ring, lineWidth: 2).padding(-1))
            }
            if agents.count > max {
                Text("+\(agents.count - max)").fixedSymbol(size * 0.36, .bold).foregroundStyle(Theme.text2)
                    .frame(width: size, height: size).background(Theme.border, in: RoundedRectangle(cornerRadius: size * 0.3, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: size * 0.3, style: .continuous).strokeBorder(ring, lineWidth: 2).padding(-1))
            }
        }
        .accessibilityHidden(true)
    }
}

/// A reply or a page, in blocks: headings, lists, quotes, code, tables. [[Wiki]] links open the wiki.
struct MarkdownView: View {
    let text: String
    var style = TextStyle.message
    var links: Color = Theme.actionText
    /// A quote's words, a list's marks, a dividing line and the one under a table's head, softer than the rest unless the bubble's color asks for more.
    var quiet: Color?
    /// Under code and tables.
    var boxes: Color?
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(Markdown.blocks(text).enumerated()), id: \.offset) { _, block in
                view(for: block)
            }
        }
        .textSelection(.enabled)
        .tint(links)
    }

    @ViewBuilder private func view(for block: Block) -> some View {
        switch block {
        case .heading(let level, let t):
            inline(t).textStyle(style.plus(level == 1 ? 6 : level == 2 ? 3 : 1), .bold).padding(.top, 4)
        case .paragraph(let t):
            inline(t).textStyle(style).lineSpacing(3)
        case .bullet(let t, let n):
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(n.map { "\($0)." } ?? "•").foregroundStyle(quiet ?? Theme.text3).monospacedDigit()
                inline(t).textStyle(style).lineSpacing(3)
            }
        case .quote(let t):
            inline(t).textStyle(style).foregroundStyle(quiet ?? Theme.text2)
                .padding(.leading, 12).overlay(alignment: .leading) { Capsule().fill(Theme.border).frame(width: 3) }
        case .code(let t, _):
            ScrollView(.horizontal, showsIndicators: false) {
                Text(t).textStyle(style.plus(-3), design: .monospaced).padding(12)
            }
            .background(boxes ?? Theme.bg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        case .table(let rows):
            ScrollView(.horizontal, showsIndicators: false) {
                Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 8) {
                    ForEach(Array(rows.enumerated()), id: \.offset) { i, row in
                        GridRow { ForEach(Array(row.enumerated()), id: \.offset) { _, cell in inline(cell).textStyle(style.plus(-2), i == 0 ? .semibold : .regular) } }
                        if i == 0 { Divider().overlay(quiet ?? Color.clear) }
                    }
                }
                .padding(12)
            }
            .background(boxes ?? Theme.bg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        case .rule:
            Divider().overlay(quiet ?? Color.clear)
        }
    }

    private func inline(_ t: String) -> Text {
        let source = Markdown.wikiLinks(t)
        let attributed = (try? AttributedString(markdown: source, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(source)
        return Text(attributed)
    }
}

/// A small colored label: what state something is in.
struct Pill: View {
    let text: String
    var color: Color = Theme.text2
    var body: some View {
        Text(text).font(.caption.weight(.semibold)).foregroundStyle(color)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(color.opacity(0.12), in: Capsule())
    }
}

/// A chat bubble: round, with the bottom corner by the speaker tighter (on the last of a group).
struct Bubble: InsettableShape {
    var mine: Bool
    var tail = true
    var inset: CGFloat = 0
    func path(in rect: CGRect) -> Path {
        let r: CGFloat = 22, t: CGFloat = tail ? 6 : 22
        return UnevenRoundedRectangle(topLeadingRadius: r, bottomLeadingRadius: mine ? r : t, bottomTrailingRadius: mine ? t : r, topTrailingRadius: r, style: .continuous)
            .path(in: rect.insetBy(dx: inset, dy: inset))
    }
    func inset(by amount: CGFloat) -> Bubble { var b = self; b.inset += amount; return b }
}

/// Dots that breathe while something works.
struct WorkingDots: View {
    @State private var on = false
    var body: some View {
        HStack(spacing: 3) {
            ForEach(0..<3) { i in
                Circle().fill(Theme.accent).frame(width: 5, height: 5)
                    .opacity(on ? 1 : 0.25)
                    .animation(.easeInOut(duration: 0.6).repeatForever().delay(Double(i) * 0.2), value: on)
            }
        }
        .onAppear { on = true }
    }
}
