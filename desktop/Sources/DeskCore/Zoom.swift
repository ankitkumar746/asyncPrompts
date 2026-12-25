import CoreGraphics
import Foundation

/// Where an enlarged picture lies on the screen, from the upper left corner.
public struct Zoom: Equatable, Sendable {
  /// Free around the whole picture.
  private static let margin: CGFloat = 40
  /// The most points one pixel of the picture gets: more shows only squares.
  private static let mostPerPixel: CGFloat = 2
  /// Even a small picture can be made this many times larger.
  private static let leastMost: CGFloat = 4

  public private(set) var frame: CGRect
  /// 1: the whole picture.
  public private(set) var scale: CGFloat = 1
  public var isIn: Bool { scale > 1 }

  /// Where it lies when all of it is shown: in the middle of the screen.
  private let home: CGRect
  private let most: CGFloat

  /// `size`: of the picture, in its own pixels.
  public init(of size: CGSize, on screen: CGSize) {
    let room = CGSize(
      width: screen.width - 2 * Self.margin, height: screen.height - 2 * Self.margin)
    let perPixel = min(Self.mostPerPixel, room.width / size.width, room.height / size.height)
    let whole = CGSize(width: size.width * perPixel, height: size.height * perPixel)
    home = CGRect(
      origin: CGPoint(
        x: (screen.width - whole.width) / 2, y: (screen.height - whole.height) / 2),
      size: whole)
    most = max(Self.leastMost, Self.mostPerPixel / perPixel)
    frame = home
  }

  /// What is under the pointer stays there.
  public mutating func zoom(by factor: CGFloat, at pointer: CGPoint) {
    let next = min(most, max(1, scale * factor))
    let change = next / scale
    scale = next
    frame.origin.x = pointer.x + (frame.minX - pointer.x) * change
    frame.origin.y = pointer.y + (frame.minY - pointer.y) * change
    settle()
  }

  public mutating func move(by distance: CGSize) {
    frame.origin.x += distance.width
    frame.origin.y += distance.height
    settle()
  }

  /// How much larger it gets when two fingers move so far; less than 0 is up.
  public static func factor(for distance: CGFloat) -> CGFloat { exp(-distance * 0.005) }

  /// It always covers the place where it began. So zooming in never shifts what is
  /// under the pointer, and zooming out ends where it began.
  private mutating func settle() {
    // From the whole size, so that it is exactly as before when it is small again.
    let size = CGSize(width: home.width * scale, height: home.height * scale)
    frame = CGRect(
      x: min(home.minX, max(home.maxX - size.width, frame.minX)),
      y: min(home.minY, max(home.maxY - size.height, frame.minY)),
      width: size.width, height: size.height)
  }
}
