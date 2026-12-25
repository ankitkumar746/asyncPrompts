import CoreGraphics

/// Whether a press on an answer button is meant for the card that is there now.
/// An answer makes the list close up, so the next card's button can come to lie
/// under the pointer, and would be pressed unread. Scrolling there yourself is
/// another matter.
public struct PressRule: Sendable {
  /// Too short to read a card, and longer than it takes to click by mistake.
  public static let pause = Duration.milliseconds(400)
  private var place: CGPoint?
  private var cameAt: ContinuousClock.Instant?
  private var movedAt: ContinuousClock.Instant?

  public init() {}

  /// Where the buttons lie in the list, which scrolling doesn't change.
  public mutating func lies(at place: CGPoint, since time: ContinuousClock.Instant) {
    if self.place == nil { cameAt = time } else if self.place != place { movedAt = time }
    self.place = place
  }

  /// Other buttons lie there now.
  public mutating func changed(at time: ContinuousClock.Instant) { movedAt = time }

  /// `clicks`: 2 for the second click of a double-click; nil for a press
  /// without the pointer, as with VoiceOver.
  public func accepts(clicks: Int?, at time: ContinuousClock.Instant, in list: ListMoves) -> Bool {
    guard let clicks else { return true }
    func isRecent(_ moment: ContinuousClock.Instant?) -> Bool {
      moment.map { time - $0 < Self.pause } ?? false
    }
    // The list builds a card when you scroll to it, so its buttons being new
    // means nothing, unless the cards changed too.
    return clicks < 2 && !isRecent(movedAt) && !isRecent(list.scrolledBackAt)
      && !(isRecent(cameAt) && isRecent(list.rearrangedAt))
  }
}

/// When the list last moved without you.
public struct ListMoves: Sendable {
  fileprivate var rearrangedAt: ContinuousClock.Instant?
  fileprivate var scrolledBackAt: ContinuousClock.Instant?

  public init() {}

  /// Other cards are in the list, or in another order, or open.
  public mutating func rearranged(at time: ContinuousClock.Instant) { rearrangedAt = time }

  /// How far the list is scrolled, and how far it can be.
  public struct Reach: Equatable, Sendable {
    var offset: CGFloat
    var end: CGFloat
    public init(offset: CGFloat, end: CGFloat) {
      self.offset = offset
      self.end = end
    }
  }

  /// A list that gets too short for where it is scrolled to has to go back: every
  /// card moves on the screen, though none does in the list.
  public mutating func reaches(
    _ new: Reach, after old: Reach, at time: ContinuousClock.Instant
  ) {
    if new.end < old.end, old.offset > new.end { scrolledBackAt = time }
  }
}

/// What clicks on the upper part of a card do: one folds an open card of the list,
/// two make a card big, or small again.
public struct HeadingClicks: Sendable {
  public enum Act: Sendable { case foldSoon, grow, shrink }
  /// How long a fold waits for a second click. The web page waits as long.
  public static let wait = Duration.milliseconds(300)
  /// The card the first click was on.
  private var first: String?

  public init() {}

  /// The pointer is pressed, wherever it is.
  public mutating func began(count: Int) { if count < 2 { first = nil } }

  /// `count`: 2 for the second click of a double-click.
  public mutating func click(_ card: String, count: Int, isBig: Bool, inList: Bool) -> Act? {
    if count < 2 {
      first = card
      return inList && !isBig ? .foldSoon : nil
    }
    // The list may have closed up since the first one, so that another card lies here.
    guard count == 2, first == card else { return nil }
    first = nil
    return isBig ? .shrink : .grow
  }
}
