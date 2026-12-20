import CoreGraphics
import Testing

@testable import DeskCore

@Suite struct PictureScaleTests {
  /// Of a card on a Retina screen.
  private func pixels(_ height: CGFloat, room: CGFloat? = nil) -> CGFloat {
    let size = CGSize(width: 820, height: height)
    let scale = PictureScale.of(size, on: 2, room: room)
    return size.width * size.height * scale * scale
  }

  @Test func `a card of usual size is as sharp as the screen`() {
    #expect(PictureScale.of(CGSize(width: 820, height: 420), on: 2, room: 600) == 2)
    #expect(PictureScale.of(CGSize(width: 820, height: 420), on: 1, room: 600) == 1)
    #expect(PictureScale.of(CGSize(width: 820, height: 420), on: 2) == 2)
  }

  @Test func `a tall card takes no more memory, however tall the window is`() {
    for height in stride(from: CGFloat(440), through: 4000, by: 40) {
      #expect(abs(pixels(height, room: 5000) - PictureScale.most) < 1)
      #expect(abs(pixels(height) - PictureScale.most) < 1)
    }
  }

  @Test func `a card with more text than room takes less`() {
    for height in stride(from: CGFloat(300), through: 4000, by: 40) {
      #expect(abs(pixels(height, room: height) - PictureScale.mostOfFull) < 1)
    }
    #expect(PictureScale.of(CGSize(width: 820, height: 120), on: 2, room: 120) == 2)
  }

  @Test func `a picture is never sharper than the screen, also an empty one`() {
    #expect(PictureScale.of(CGSize(width: 10, height: 10), on: 2) == 2)
    #expect(PictureScale.of(.zero, on: 2, room: 0) == 2)
  }
}
