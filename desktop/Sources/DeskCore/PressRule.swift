/// Whether a press on an answer button is meant for the card that is there now.
/// An answer makes the list close up, so the next card's button can come to lie
/// under the pointer, and would be pressed unread.
public struct PressRule: Sendable {
  /// Too short to read a card, and longer than it takes to click by mistake.
  static let pause = Duration.milliseconds(400)
  private var movedAt: ContinuousClock.Instant?

  public init() {}

  /// The button has come, or lies somewhere else now.
  public mutating func moved(at time: ContinuousClock.Instant) { movedAt = time }

  /// `clicks`: 2 for the second click of a double-click; nil for a press
  /// without the pointer, as with VoiceOver.
  public func accepts(clicks: Int?, at time: ContinuousClock.Instant) -> Bool {
    guard let clicks else { return true }
    return clicks < 2 && movedAt.map { time - $0 >= Self.pause } ?? true
  }
}
