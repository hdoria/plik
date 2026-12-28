import Foundation

/// Where an e-mail address may go on in another line: before its @ and before each dot. The iPhone breaks one that
/// doesn't fit at whatever letter is at the edge ("example.c" and "om" under it).
public enum AddressBreaks {
    /// A place to break that takes no room. It is for the drawing alone: whoever draws it says the text as it is to
    /// VoiceOver, and nothing copied has it (AddressText, in the app).
    static let mark: Character = "\u{200B}"

    /// The text with those places in the addresses it has. Any other word stays as it is.
    public static func drawn(_ text: String) -> String {
        text.split(omittingEmptySubsequences: false, whereSeparator: \.isWhitespace).reversed().reduce(into: text) { out, word in
            guard let at = word.firstIndex(of: "@"), at > word.startIndex, word.index(after: at) < word.endIndex else { return }
            // From the end, as each mark moves what is after it. Not after the last dot of a sentence.
            for i in word.indices.dropFirst().dropLast().reversed() where word[i] == "@" || word[i] == "." { out.insert(mark, at: i) }
        }
    }
}
