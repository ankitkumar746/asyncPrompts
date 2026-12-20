import CoreGraphics
import Foundation

// What the view of a card's text needs to know and that has no fonts or windows.

/// Keeps the blocks of the last text: a view is made anew on every redraw, and
/// parsing a long card each time would be felt.
@MainActor public final class ParsedOnce {
  private let parse: (String) -> [Block]
  private var last: (source: String, blocks: [Block])?

  public convenience init() { self.init(parse: MarkdownBlocks.parse) }
  init(parse: @escaping (String) -> [Block]) { self.parse = parse }

  public func blocks(of source: String) -> [Block] {
    if let last, last.source == source { return last.blocks }
    let blocks = parse(source)
    last = (source, blocks)
    return blocks
  }
}

/// A stretch of text that is one link, or none.
public struct LinkPart {
  public let text: AttributedString
  public let link: LinkAddress?

  /// A link's words can name another site than it opens, so VoiceOver says which.
  public var spoken: String {
    String(text.characters) + (link.map { " (link to \($0.host))" } ?? "")
  }
}

extension AttributedString {
  /// The text cut where a link starts or ends.
  public var linkParts: [LinkPart] {
    runs[\.link].map { link, range in
      LinkPart(text: AttributedString(self[range]), link: link.flatMap(LinkAddress.init))
    }
  }
}

/// The parts of a piece of code that get a colour: enough to read it by, in most languages.
public enum CodeParts {
  public enum Kind: Sendable {
    case keyword, text, comment
  }
  private static let keywords: Set<Substring> = [
    "const", "let", "var", "return", "await", "async", "function", "export", "import", "from",
    "if", "else", "for", "new", "class", "func", "def",
  ]

  /// None in a large block: text in one colour takes about a third of the memory.
  /// `most` is how many signs have room in the block; so many took 19 MB in colour.
  public static func find(in code: String, most: Int = 8000) -> [(
    range: Range<String.Index>, kind: Kind
  )] {
    let lines = code.split(separator: "\n", omittingEmptySubsequences: false).map(\.count)
    guard lines.count * (lines.max() ?? 0) <= most else { return [] }
    var found: [(Range<String.Index>, Kind)] = []
    var at = code.startIndex
    while at < code.endIndex {
      let rest = code[at...]
      let sign = rest.first
      var end = code.index(after: at)
      if rest.hasPrefix("//") {
        let isAddress = at > code.startIndex && code[code.index(before: at)] == ":"
        end = rest.firstIndex(where: \.isNewline) ?? code.endIndex
        if isAddress { end = code.index(at, offsetBy: 2) } else { found.append((at..<end, .comment)) }
      } else if sign == "\"" || sign == "'" {
        if let close = rest.dropFirst().firstIndex(where: { $0 == sign || $0.isNewline }),
          code[close] == sign
        {
          end = code.index(after: close)
          found.append((at..<end, .text))
        }
      } else if isInWord(sign) {
        let word = rest.prefix(while: isInWord)
        end = word.endIndex
        if keywords.contains(word) { found.append((at..<end, .keyword)) }
      }
      at = end
    }
    return found
  }

  private static func isInWord(_ sign: Character?) -> Bool {
    sign.map { $0.isLetter || $0.isNumber || $0 == "_" } ?? false
  }
}

/// How wide a table's columns are.
public enum TableWidths {
  /// A column may wrap its words down to this width, not further: the table scrolls instead.
  static let least: CGFloat = 160

  /// `ideal` is what each column needs without wrapping. Without a `width` to
  /// fit into, every column is as narrow as it may get.
  public static func fit(_ ideal: [CGFloat], into width: CGFloat?, gap: CGFloat) -> [CGFloat] {
    let narrow = ideal.map { min($0, least) }
    let spare = (width ?? 0) - gap * CGFloat(ideal.count - 1) - narrow.reduce(0, +)
    let wanted = ideal.reduce(0, +) - narrow.reduce(0, +)
    guard wanted > 0, spare > 0 else { return narrow }
    let share = min(1, spare / wanted)
    return zip(ideal, narrow).map { $1 + ($0 - $1) * share }
  }
}

/// Where a small box goes that says something about what is under the pointer.
public enum BoxPlace {
  /// Under `target`, or over it when there is no room; never outside at the sides.
  public static func origin(
    of size: CGSize, beside target: CGRect, in bounds: CGSize, gap: CGFloat
  ) -> CGPoint {
    let under = target.maxY + gap
    let over = target.minY - gap - size.height
    return CGPoint(
      x: max(0, min(target.minX, bounds.width - size.width)),
      y: under + size.height > bounds.height && over >= 0 ? over : under)
  }
}
