import SwiftUI

// Every size of text in the app, and how it follows the size of text chosen in the iPhone's Settings. A screen asks
// for a style by name (`.textStyle(.body, .semibold)`) and never for a size: test/mobile-text-sizes.test.ts refuses one.
//
// The system's own styles (`.footnote`, `.headline`) already follow it, and stay as they are where they are used.
// They have other sizes and weights than the redesign's, so they can't take the place of these.

/// A size of text, as it is with the system's normal size, and how far it grows.
struct TextStyle: Equatable, Sendable {
    let size: CGFloat
    /// The system's style of about this size: ours grows as much as it does.
    let like: Font.TextStyle
    /// The size chosen in Settings from which it grows no more. Nil: it always grows.
    var limit: DynamicTypeSize?

    // What is read: it grows to the end.
    static let label = TextStyle(size: 12, like: .caption)
    static let note = TextStyle(size: 13, like: .footnote)
    static let detail = TextStyle(size: 14, like: .subheadline)
    static let body = TextStyle(size: 15, like: .subheadline)
    static let message = TextStyle(size: 16, like: .callout)
    static let name = TextStyle(size: 17, like: .body)
    static let action = TextStyle(size: 18, like: .body)

    // Titles of a card or a group: past the limit the text under them is as large.
    static let document = TextStyle(size: 20, like: .title3, limit: cardTitles)
    static let group = TextStyle(size: 21, like: .title3, limit: cardTitles)
    static let card = TextStyle(size: 22, like: .title2, limit: cardTitles)
    static let count = TextStyle(size: 23, like: .title2, limit: cardTitles)
    static let person = TextStyle(size: 24, like: .title2, limit: cardTitles)
    static let figure = TextStyle(size: 26, like: .title, limit: cardTitles)

    // Titles of a whole screen: they start large, and a long word has to fit in the width.
    static let page = TextStyle(size: 30, like: .title, limit: screenTitles)
    static let step = TextStyle(size: 32, like: .largeTitle, limit: screenTitles)
    static let screen = TextStyle(size: 34, like: .largeTitle, limit: screenTitles)
    static let opening = TextStyle(size: 38, like: .largeTitle, limit: screenTitles)

    // One line in a place that is as wide as it is: past the limit the words would be cut.
    static let field = TextStyle(size: 16, like: .callout, limit: .accessibility2)
    static let segment = TextStyle(size: 14, like: .subheadline, limit: .accessibility1)
    static let bar = TextStyle(size: 16, like: .callout, limit: .accessibility1)

    /// A notice held over the field of a conversation, which has to leave room for the messages.
    static let pinned = TextStyle(size: 14, like: .subheadline, limit: .accessibility2)

    // Who a conversation is with. The system's bar at the top doesn't get taller, and what the agent does is a whole
    // line there already: it is one tap away in full, on the agent's page.
    static let barName = TextStyle(size: 17, like: .body, limit: .xxLarge)
    static let barNote = TextStyle(size: 13, like: .footnote, limit: .large)

    /// Under the icons of the tab bar, and the count on one: four places share the width. It grows as a title does,
    /// little by little: the small styles go up at once to a size that no longer fits on an iPhone of 375 points.
    static let tab = TextStyle(size: 11, like: .title, limit: .xxLarge)

    private static let cardTitles = DynamicTypeSize.accessibility2
    private static let screenTitles = DynamicTypeSize.accessibility1

    /// A size worked out from this one (a heading in a message), that grows as it does.
    func plus(_ points: CGFloat) -> TextStyle { TextStyle(size: size + points, like: like, limit: limit) }

    /// How large it is with this size chosen in Settings.
    func points(at chosen: DynamicTypeSize) -> CGFloat {
        // Said, and not left to the rounding of what follows: with the normal size nothing changes.
        guard chosen != .large else { return size }
        let shown = limit.map { min(chosen, $0) } ?? chosen
        let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(shown))
        return UIFontMetrics(forTextStyle: UIFont.TextStyle(like)).scaledValue(for: size, compatibleWith: traits)
    }
}

private extension UIFont.TextStyle {
    init(_ style: Font.TextStyle) {
        switch style {
        case .largeTitle: self = .largeTitle
        case .title: self = .title1
        case .title2: self = .title2
        case .title3: self = .title3
        case .callout: self = .callout
        case .subheadline: self = .subheadline
        case .footnote: self = .footnote
        case .caption: self = .caption1
        case .caption2: self = .caption2
        default: self = .body
        }
    }
}

private struct Styled: ViewModifier {
    let style: TextStyle
    let weight: Font.Weight
    let design: Font.Design
    @Environment(\.dynamicTypeSize) private var chosen

    func body(content: Content) -> some View {
        content.font(.system(size: style.points(at: chosen), weight: weight, design: design))
    }
}

/// A number of lines for the normal size of text. Larger text takes the lines it needs, or `large` of them.
private struct Lines: ViewModifier {
    let normal: Int?
    let large: Int?
    let shrink: CGFloat
    @Environment(\.dynamicTypeSize) private var chosen

    func body(content: Content) -> some View {
        content.lineLimit(chosen > .large ? large : normal).minimumScaleFactor(chosen > .large ? 1 : shrink)
    }
}

extension View {
    /// Text in one of the app's sizes, which follows the size chosen in Settings.
    func textStyle(_ style: TextStyle, _ weight: Font.Weight = .regular, design: Font.Design = .default) -> some View {
        modifier(Styled(style: style, weight: weight, design: design))
    }

    /// A title, in the app's rounded face.
    func titleStyle(_ style: TextStyle, _ weight: Font.Weight = .black) -> some View {
        modifier(Styled(style: style, weight: weight, design: .rounded))
    }

    /// A symbol in a frame that doesn't grow, or initials in a circle: it doesn't either. Never for text to read.
    func fixedSymbol(_ size: CGFloat, _ weight: Font.Weight = .regular, design: Font.Design = .default) -> some View {
        font(.system(size: size, weight: weight, design: design))
    }

    /// A symbol beside a text, with no frame of its own: it grows with the text, up to a point.
    func symbol(_ size: CGFloat, _ weight: Font.Weight = .regular) -> some View {
        modifier(Styled(style: TextStyle(size: size, like: .body, limit: .accessibility1), weight: weight, design: .default))
    }

    /// At most `normal` lines with the normal size of text, where it may `shrink` to fit in them. Larger text never
    /// shrinks, and is never cut unless `large` says after how many lines (the start of something that opens whole).
    func lines(_ normal: Int?, large: Int? = nil, shrink: CGFloat = 1) -> some View {
        modifier(Lines(normal: normal, large: large, shrink: shrink))
    }
}

/// Side by side with the normal sizes of text, and one under the other with the accessibility ones, where a line has
/// no room for both, or already `from` a smaller size where the place is narrow.
struct SideOrStack<Content: View>: View {
    var alignment: VerticalAlignment = .center
    var spacing: CGFloat?
    var stacked: CGFloat = 4 // between them, one under the other
    var margin: CGFloat = 0 // over and under them, with larger text: a row's height no longer gives it
    var from = DynamicTypeSize.accessibility1
    @ViewBuilder var content: Content
    @Environment(\.dynamicTypeSize) private var chosen

    var body: some View {
        let stacks = chosen >= from
        let layout = stacks
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: stacked))
            : AnyLayout(HStackLayout(alignment: alignment, spacing: spacing))
        layout { content }
            .padding(.vertical, chosen > .large ? margin : 0)
            .frame(maxWidth: stacks ? .infinity : nil, alignment: .leading)
            // Inside a button or a link, a text that wraps goes to the middle on its own.
            .transformEnvironment(\.multilineTextAlignment) { if chosen > .large { $0 = .leading } }
            .environment(\.stacked, stacks)
    }
}

/// Whether the `SideOrStack` around it has one thing under the other.
private struct StackedKey: EnvironmentKey { static let defaultValue = false }

private extension EnvironmentValues {
    var stacked: Bool {
        get { self[StackedKey.self] }
        set { self[StackedKey.self] = newValue }
    }
}

/// What only makes sense side by side: the space or the line between two texts in a `SideOrStack`.
struct SideOnly<Content: View>: View {
    @ViewBuilder var content: Content
    @Environment(\.stacked) private var stacked

    var body: some View {
        if !stacked { content }
    }
}

/// As wide as `normal` points, or all the width there is with the accessibility sizes.
private struct Widest: ViewModifier {
    let normal: CGFloat
    @Environment(\.dynamicTypeSize) private var chosen

    func body(content: Content) -> some View {
        content.frame(maxWidth: chosen.isAccessibilitySize ? .infinity : normal, alignment: .leading)
    }
}

/// The words of a pill button: larger text takes more than one line, in the middle and off the round ends.
private struct PillLabel: ViewModifier {
    @Environment(\.dynamicTypeSize) private var chosen

    func body(content: Content) -> some View {
        let large = chosen > .large
        content
            .transformEnvironment(\.multilineTextAlignment) { if large { $0 = .center } }
            .padding(.horizontal, large ? 16 : 0).padding(.vertical, large ? 8 : 0)
    }
}

/// The space over and under a row: at the normal size its minimum height already gives it.
private struct RowMargin: ViewModifier {
    @Environment(\.dynamicTypeSize) private var chosen

    func body(content: Content) -> some View { content.padding(.vertical, chosen > .large ? 10 : 0) }
}

/// A screen that takes the whole height, and scrolls when larger text needs more than that.
private struct FillsOrScrolls: ViewModifier {
    @Environment(\.dynamicTypeSize) private var chosen

    func body(content: Content) -> some View {
        if chosen > .large {
            GeometryReader { screen in
                ScrollView { content.frame(minHeight: screen.size.height).frame(width: screen.size.width) }
                    .scrollBounceBehavior(.basedOnSize)
            }
        } else {
            content
        }
    }
}

extension View {
    func pillLabel() -> some View { modifier(PillLabel()) }

    func widest(_ normal: CGFloat) -> some View { modifier(Widest(normal: normal)) }

    func rowMargin() -> some View { modifier(RowMargin()) }

    func fillsOrScrolls() -> some View { modifier(FillsOrScrolls()) }
}
