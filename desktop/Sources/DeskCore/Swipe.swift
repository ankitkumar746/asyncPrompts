import Foundation

/// What turning a mouse wheel or moving two fingers does in the stack: one
/// swipe, one card; keep swiping for more.
public struct Swipe: Sendable {
  public enum Part: Sendable {
    /// Of a mouse wheel, which doesn't say where a turn begins or ends.
    case wheel
    /// Of fingers on a trackpad.
    case began, moved
    /// They lie on it and haven't moved yet.
    case resting
    /// What macOS adds after the fingers are lifted.
    case glide
  }
  public enum Meaning: Equatable, Sendable {
    case flip(next: Bool)
    /// For the text under the pointer.
    case passedOn
    case ignored
  }

  /// How far the fingers move for the first card, and for each one after it.
  private static let first: CGFloat = 36
  private static let further: CGFloat = 130
  /// Between two cards flipped with a wheel, in seconds.
  private static let wheelPause = 0.16
  /// A wheel that rests this long begins a new turn.
  private static let wheelRest = 0.4
  /// Fingers that move after this long without `began`: a text took that itself.
  private static let lost = 0.4
  /// Less than this out of sight hides no words.
  private static let hidesNothing: CGFloat = 8

  /// Decided when a swipe begins, so one that brings a long card doesn't scroll it,
  /// and one that reaches the end of a text doesn't flip it: the next one does.
  private var scrollsText = false
  /// Wide code and tables scroll sideways. Nil until the fingers have moved far
  /// enough to tell: they seldom begin quite straight.
  private var isSideways: Bool?
  private static let enoughToTell: CGFloat = 5
  private var moved = CGSize.zero
  private var travel: CGFloat = 0
  private var hasFlipped = false
  private var lastMove = -Double.infinity
  private var lastWheelFlip = -Double.infinity

  public init() {}

  /// `distance`: more than 0 when the fingers move down. `across`: how far they
  /// move sideways. `textRoom`: how far the text under the pointer can scroll that way.
  public mutating func turn(
    _ part: Part, by distance: CGFloat, across: CGFloat = 0, at time: TimeInterval,
    textRoom: CGFloat
  ) -> Meaning {
    // A text that took this would keep the whole swipe for itself.
    if part == .resting { return .ignored }
    let pause = time - lastMove
    let begins =
      part == .began || part == .wheel && pause > Self.wheelRest
      || part == .moved && pause > Self.lost
    lastMove = time
    let canScroll = textRoom > Self.hidesNothing
    if begins {
      scrollsText = canScroll
      isSideways = nil
      moved = .zero
      travel = 0
      hasFlipped = false
    }
    moved.width += across
    moved.height += distance
    let far = abs(moved.width) + abs(moved.height)
    if isSideways == nil, far > (part == .wheel ? 0 : Self.enoughToTell) {
      isSideways = abs(moved.width) > abs(moved.height)
    }
    if scrollsText || isSideways == true { return .passedOn }
    switch part {
    case .glide, .resting: return .ignored
    case .wheel:
      guard distance != 0, time - lastWheelFlip > Self.wheelPause else { return .ignored }
      lastWheelFlip = time
      return .flip(next: distance > 0)
    case .began, .moved:
      // It began a little the other way, where the text ends.
      if canScroll, !hasFlipped { return .ignored }
      travel += distance
      guard abs(travel) > (hasFlipped ? Self.further : Self.first) else { return .ignored }
      defer { travel = 0 }
      hasFlipped = true
      return .flip(next: travel > 0)
    }
  }
}
