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

  @Test func `the taller a card, the less its picture may take, without a jump`() {
    // A flip needs two, beside a real card that takes more itself the taller it is.
    #expect(pixels(1000, room: 1100) < 500_000)
    for height in stride(from: CGFloat(440), through: 4000, by: 10) {
      let now = pixels(height, room: 5000)
      #expect(now <= PictureScale.most && now >= PictureScale.mostOfFull - 1)
      #expect(abs(now - pixels(height)) < 1)
      #expect(abs(now - pixels(height - 10)) < 100_000)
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
