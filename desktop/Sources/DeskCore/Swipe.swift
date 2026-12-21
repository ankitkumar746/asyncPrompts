import Foundation

/// What turning a mouse wheel or moving two fingers does in the stack: one
/// swipe, one card; keep swiping for more.
public struct Swipe: Sendable {
  public enum Part: Sendable {
    /// Of a mouse wheel, which doesn't say where a turn begins or ends.
    case wheel
    /// Of fingers on a trackpad.
    case began, moved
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

  /// Decided when a swipe begins, so one that brings a long card doesn't
  /// scroll it, and one that scrolls a card never flips it.
  private var scrollsText = false
  /// Wide code and tables scroll sideways. Nil until the fingers have moved far
  /// enough to tell: they seldom begin quite straight.
  private var isSideways: Bool?
  private static let enoughToTell: CGFloat = 5
  private var moved = CGSize.zero
  private var travel: CGFloat = 0
  private var hasFlipped = false
  private var lastWheel = -Double.infinity
  private var lastWheelFlip = -Double.infinity

  public init() {}

  /// `distance`: more than 0 when the fingers move down. `across`: how far they
  /// move sideways. `overText`: the pointer is over a text that can scroll.
  public mutating func turn(
    _ part: Part, by distance: CGFloat, across: CGFloat = 0, at time: TimeInterval,
    overText: Bool
  ) -> Meaning {
    let begins = part == .began || part == .wheel && time - lastWheel > Self.wheelRest
    if part == .wheel { lastWheel = time }
    if begins {
      scrollsText = overText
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
    case .glide: return .ignored
    case .wheel:
      guard distance != 0, time - lastWheelFlip > Self.wheelPause else { return .ignored }
      lastWheelFlip = time
      return .flip(next: distance > 0)
    case .began, .moved:
      travel += distance
      guard abs(travel) > (hasFlipped ? Self.further : Self.first) else { return .ignored }
      defer { travel = 0 }
      hasFlipped = true
      return .flip(next: travel > 0)
    }
  }
}
