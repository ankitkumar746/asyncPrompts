/// Whether a key press in the stack is meant for the card that is in front now.
/// `PressRule` is the same for the pointer.
public struct KeyRule: Sendable {
  public enum Key: Sendable {
    /// Picks or sends.
    case answer
    case flip, other
  }

  private var cameAt: ContinuousClock.Instant?
  private var isInterrupted = false

  public init() {}

  /// Another card is in front, and you didn't turn to it. `whileWriting`: you
  /// were writing on the one before.
  public mutating func cardCame(at time: ContinuousClock.Instant, whileWriting: Bool) {
    cameAt = time
    isInterrupted = whileWriting
  }

  public mutating func accepts(_ key: Key, at time: ContinuousClock.Instant) -> Bool {
    guard let cameAt, time - cameAt < PressRule.pause else {
      self.cameAt = nil
      return true
    }
    // Letters for the card that has gone: none of them counts until you pause.
    if isInterrupted { self.cameAt = time }
    return !isInterrupted && key != .answer
  }
}
