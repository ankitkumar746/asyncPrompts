import CoreGraphics

/// How sharp the pictures of cards are that move. A turn needs two of them
/// beside the real cards, all in 50 MB, so some are less sharp while they move.
public enum PictureScale {
  /// The most pixels of one picture: about 430 points of a card on a Retina screen.
  static let most: CGFloat = 1_400_000
  /// From this height on, in points, a picture may take less.
  static let tall: CGFloat = 430
  /// For a card with more text than it has room for: what you don't see of it
  /// takes memory too, so less is left for its picture.
  static let mostOfFull: CGFloat = 450_000

  /// For a picture of this size, in points, on a screen of this `scale`.
  /// `room`: how tall the card could get; nil when it is not in the stack.
  public static func of(_ size: CGSize, on scale: CGFloat, room: CGFloat? = nil) -> CGFloat {
    let full = size.width * size.height * scale * scale
    let isFull = room.map { size.height > $0 - 1 } ?? false
    // A tall card takes more memory itself, so less is left for its picture too.
    let share = min(1, tall / max(size.height, 1))
    let most = isFull ? mostOfFull : max(mostOfFull, most * share * share)
    return full > most ? scale * (most / full).squareRoot() : scale
  }
}
