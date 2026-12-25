import CoreGraphics
import Foundation
import Testing

@testable import DeskCore

/// A screen 1000 wide and 800 high, with a menu bar of 30 and a Dock of 70.
struct TabPlaceTests {
  private let screen = CGRect(x: 0, y: 70, width: 1000, height: 700)
  private let size = CGSize(width: 60, height: 36)

  private func frame(_ place: TabPlace?) -> CGRect { TabPlace.frame(place, size, in: screen) }
  private func dragged(to point: CGPoint, from place: TabPlace? = nil) -> TabPlace {
    TabPlace.dragged(
      from: place, to: point, grabbedAt: CGPoint(x: 30, y: 18), size, in: screen)
  }

  @Test func `until you move it, it is at the right, a little under the menu bar`() {
    #expect(frame(nil) == CGRect(x: 940, y: 698, width: 60, height: 36))
  }

  @Test(arguments: [
    (CGPoint(x: 990, y: 300), TabPlace.Edge.right, CGPoint(x: 940, y: 282)),
    (CGPoint(x: 10, y: 300), .left, CGPoint(x: 0, y: 282)),
    (CGPoint(x: 400, y: 760), .top, CGPoint(x: 370, y: 734)),
    (CGPoint(x: 400, y: 90), .bottom, CGPoint(x: 370, y: 70)),
  ])
  func `it goes to the edge nearest to the pointer, and lies under it`(
    pointer: CGPoint, edge: TabPlace.Edge, corner: CGPoint
  ) {
    let place = dragged(to: pointer)
    #expect(place.edge == edge)
    let frame = frame(place)
    #expect(abs(frame.minX - corner.x) < 0.01 && abs(frame.minY - corner.y) < 0.01)
  }

  @Test func `it never leaves the screen, wherever the pointer goes`() {
    for point in [
      CGPoint(x: -500, y: -500), CGPoint(x: 2000, y: 2000), CGPoint(x: 1000, y: 770),
      CGPoint(x: 0, y: 70), CGPoint(x: 500, y: 5000),
    ] {
      #expect(screen.contains(frame(dragged(to: point))))
    }
  }

  @Test func `in a corner it doesn't jump to and fro`() {
    // 30 from the right and 25 from the top: the top is nearer, but not by much.
    let corner = CGPoint(x: 970, y: 745)
    #expect(dragged(to: corner, from: TabPlace(edge: .right, part: 0)).edge == .right)
    #expect(dragged(to: corner, from: TabPlace(edge: .top, part: 1)).edge == .top)
  }

  @Test func `on another screen it lies as far along the edge`() {
    let place = TabPlace(edge: .left, part: 0.5)
    let small = CGRect(x: 0, y: 0, width: 600, height: 436)
    #expect(TabPlace.frame(place, size, in: small) == CGRect(x: 0, y: 200, width: 60, height: 36))
  }

  @Test func `it is kept as text, and text that makes no sense is no place`() throws {
    let place = TabPlace(edge: .bottom, part: 0.25)
    #expect(TabPlace(place.text) == place)
    for text in ["", "left", "middle 0.5", "left x", "left nan", "left 7"] {
      #expect(TabPlace(text) == nil)
    }
  }

  @Test func `a press that hardly moves is a click`() {
    var press = TabPress(at: CGPoint(x: 100, y: 100))
    let shaken = press.moves(to: CGPoint(x: 102, y: 102))
    #expect(!shaken && press.isClick)
    let away = press.moves(to: CGPoint(x: 106, y: 100))
    let back = press.moves(to: CGPoint(x: 100, y: 100))
    #expect(away && back && !press.isClick)
  }
}
