import CoreGraphics

/// Where the text of a card is read. Each is laid out in its own way.
public enum Reader: Hashable, Sendable { case stack, list, big }

/// How far down a list is, told by a card: how tall the ones above it are is not
/// known until they are laid out.
public struct ListPlace: Equatable, Sendable {
  /// The first card that can be seen.
  public var card: String
  /// How much of it is above the list's upper edge; less than 0 when it is below.
  public var above: CGFloat
  public init(card: String, above: CGFloat) { (self.card, self.above) = (card, above) }
}

/// Where the cursor is in a field, and how far its text is scrolled.
public struct FieldPlace: Equatable, Sendable {
  /// What is selected, in UTF-16 units as macOS counts; empty for a cursor.
  public var cursor: Range<Int>
  public var scrolled: CGFloat
  public init(cursor: Range<Int>, scrolled: CGFloat) {
    (self.cursor, self.scrolled) = (cursor, scrolled)
  }
}

/// How you left the cards of a project. Kept as long as the app runs, while the
/// cards themselves leave memory.
struct Reading {
  var unfolded: Set<String> = []
  var details: Set<String> = []
  var kept: [String: Talk.Kept] = [:]
  var longTalks: Set<String> = []
  var changing: Set<String> = []
  var optionless: Set<String> = []
  /// How far down each text is, by card.
  var texts: [String: [Reader: CGFloat]] = [:]
  var lists: [Arrangement: ListPlace] = [:]
  var fields: [String: FieldPlace] = [:]
  /// The big card.
  var grown: String?
  /// The cards that waited for you then.
  var waiting: Set<String> = []

  /// Forgets the cards that are gone.
  mutating func keep(only ids: Set<String>) {
    unfolded.formIntersection(ids)
    details.formIntersection(ids)
    kept = kept.filter { ids.contains($0.key) }
    longTalks.formIntersection(ids)
    changing.formIntersection(ids)
    optionless.formIntersection(ids)
    texts = texts.filter { ids.contains($0.key) }
    // The bar's own begins with the "/".
    fields = fields.filter { name, _ in
      name.hasPrefix("/") || ids.contains(name.split(separator: "/").dropLast().joined(separator: "/"))
    }
  }
}

extension Board {
  /// How far down a card's text is; 0 at its top.
  public func place(in id: String, _ reader: Reader) -> CGFloat { texts[id]?[reader] ?? 0 }

  public func reads(_ id: String, at place: CGFloat, in reader: Reader) {
    texts[id, default: [:]][reader] = place > 0 ? place : nil
  }

  /// Where this list was when it was last seen; nil: at its top.
  public var listPlace: ListPlace? { lists[arrangement] }

  /// The list goes out of sight.
  public func leaveList() {
    if arrangement != .stack, isComplete, let findListPlace { lists[arrangement] = findListPlace() }
  }
}

/// Where a big card is answered, in a window wide enough for both.
public enum AnswerPlace: String, Sendable { case below, right }
