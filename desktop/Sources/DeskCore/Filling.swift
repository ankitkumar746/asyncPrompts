import CoreGraphics
import Foundation

/// How much of a text can be seen at the top of a card. A picture of the card
/// needs no more, and a long text would take a tenth of a second to draw. Counts
/// with the lowest height something can have, so rather too much than too little.
private enum Lowest {
  static let line: CGFloat = 20
  static let codeLine: CGFloat = 15
  static let gap: CGFloat = 11
  /// More letters than fit in a line.
  static let letters = 200
}

extension [Block] {
  /// The first ones, until they fill so many points for certain.
  public func filling(_ room: CGFloat) -> [Block] {
    var left = room
    var seen: [Block] = []
    for block in self where left > 0 {
      seen.append(block.cut(to: left))
      left -= block.lowest + Lowest.gap
    }
    return seen
  }
}

extension Array {
  /// Messages of a conversation: each takes a line and the gap to the next.
  public func fillingWithMessages(_ room: CGFloat) -> ArraySlice<Element> {
    prefix(Int((room / (Lowest.line + Lowest.gap)).rounded(.up)))
  }
}

extension Block {
  fileprivate var lowest: CGFloat {
    switch self {
    case .text(let text), .heading(_, let text), .item(_, _, let text), .quote(let text):
      CGFloat(text.characters.count / Lowest.letters + 1) * Lowest.line
    case .code(let text, _, _): CGFloat(text.count { $0 == "\n" } + 1) * Lowest.codeLine
    case .table(let rows): CGFloat(TablePart(of: rows).rows.count) * Lowest.line
    case .diagram: Lowest.line
    case .rule: 1
    }
  }

  /// Without what lies more than `room` below its top.
  fileprivate func cut(to room: CGFloat) -> Block {
    guard lowest > room else { return self }
    func lines(_ height: CGFloat) -> Int { Int((room / height).rounded(.up)) }
    func cut(_ text: AttributedString) -> AttributedString {
      AttributedString(text.prefix(lines(Lowest.line) * Lowest.letters))
    }
    return switch self {
    case .text(let text): .text(cut(text))
    case .heading(let level, let text): .heading(level: level, text: cut(text))
    case .item(let marker, let depth, let text):
      .item(marker: marker, depth: depth, text: cut(text))
    case .quote(let text): .quote(cut(text))
    case .code(let text, let language, let hasColours):
      .code(
        text: text.split(separator: "\n", omittingEmptySubsequences: false)
          .prefix(lines(Lowest.codeLine)).joined(separator: "\n"), language: language,
        hasColours: hasColours && CodeParts.hasRoom(for: text))
    // The widest cell says how wide a column is, wherever it is; and no more
    // than 200 cells are drawn anyway.
    case .table, .diagram, .rule: self
    }
  }
}

extension AttributedString {
  fileprivate func prefix(_ count: Int) -> AttributedSubstring {
    self[startIndex..<index(startIndex, offsetByCharacters: min(count, characters.count))]
  }
}
