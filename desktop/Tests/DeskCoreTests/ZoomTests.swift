import CoreGraphics
import Testing

@testable import DeskCore

@Suite struct ZoomTests {
  private let screen = CGSize(width: 1500, height: 900)
  private func zoom(_ width: CGFloat, _ height: CGFloat) -> Zoom {
    Zoom(of: CGSize(width: width, height: height), on: screen)
  }

  @Test func `a large picture fills the screen but for a margin, a small one gets twice its size`() {
    #expect(zoom(2840, 1640).frame == CGRect(x: 40, y: 40, width: 1420, height: 820))
    #expect(zoom(1000, 4100).frame == CGRect(x: 650, y: 40, width: 200, height: 820))
    #expect(zoom(200, 100).frame == CGRect(x: 550, y: 350, width: 400, height: 200))
  }

  @Test func `what is under the pointer stays there`() {
    var zoom = zoom(2840, 1640)
    let pointer = CGPoint(x: 400, y: 300)
    func part() -> CGPoint {
      CGPoint(
        x: (pointer.x - zoom.frame.minX) / zoom.frame.width,
        y: (pointer.y - zoom.frame.minY) / zoom.frame.height)
    }
    let before = part()
    for _ in 1...5 { zoom.zoom(by: 1.2, at: pointer) }
    #expect(abs(part().x - before.x) < 0.001 && abs(part().y - before.y) < 0.001)
    #expect(abs(zoom.scale - 2.48832) < 0.001)
  }

  @Test func `zooming out ends where it began, wherever the pointer is`() {
    var zoom = zoom(2840, 1640)
    let home = zoom.frame
    zoom.zoom(by: 4, at: CGPoint(x: 1490, y: 890))
    zoom.zoom(by: 0.01, at: CGPoint(x: 10, y: 10))
    #expect(zoom.frame == home)
    #expect(!zoom.isIn)
  }

  @Test func `it stops where each pixel of the picture is large`() {
    var large = zoom(5680, 3280)
    large.zoom(by: 1000, at: .zero)
    #expect(large.scale == 8)  // two points for each pixel
    var small = zoom(200, 100)
    small.zoom(by: 1000, at: .zero)
    #expect(small.scale == 4)
  }

  @Test func `also at first, while it still fits`() {
    var zoom = zoom(2840, 1640)
    zoom.zoom(by: 1.05, at: CGPoint(x: 40, y: 860))  // its lower left corner
    #expect(abs(zoom.frame.minX - 40) < 0.001 && abs(zoom.frame.maxY - 860) < 0.001)
  }

  @Test func `it can be moved until its edge is where it began`() {
    var zoom = zoom(2840, 1640)
    let home = zoom.frame
    zoom.move(by: CGSize(width: 30, height: 30))
    #expect(zoom.frame == home)
    zoom.zoom(by: 2, at: CGPoint(x: 750, y: 450))
    zoom.move(by: CGSize(width: 10, height: -10))
    #expect(zoom.frame.minX == -660 && zoom.frame.minY == -380)
    zoom.move(by: CGSize(width: 5000, height: -5000))
    #expect(zoom.frame.minX == 40 && zoom.frame.maxY == 860)
  }

  @Test func `fingers that move up make it larger, and as far down as small as before`() {
    #expect(Zoom.factor(for: -100) > 1.5)
    #expect(abs(Zoom.factor(for: -100) * Zoom.factor(for: 100) - 1) < 0.0001)
    #expect(Zoom.factor(for: 0) == 1)
  }
}
