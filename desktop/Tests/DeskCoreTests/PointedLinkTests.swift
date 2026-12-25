import CoreGraphics
import Foundation
import Testing

@testable import DeskCore

private func area(_ address: String, x: CGFloat = 0) throws -> PointedLink.Area {
  let link = try #require(URL(string: address).flatMap(LinkAddress.init))
  return .init(link: link, rect: CGRect(x: x, y: 0, width: 100, height: 20))
}

/// A text as it was last drawn: its links, and the one the box names.
private func drawn(_ areas: [PointedLink.Area], box: PointedLink.Area?) -> PointedLink {
  var pointed = PointedLink()
  pointed.draw(areas, box: box)
  return pointed
}

private let inside = CGPoint(x: 50, y: 10)

@Suite struct PointedLinkTests {
  @Test func `a click opens the link that the box names`() throws {
    let safe = try area("https://docs.apple.com/safe")
    var pointed = drawn([safe], box: safe)
    pointed.press(at: inside)
    #expect(pointed.release(at: inside) == safe.link)
    #expect(pointed.release(at: inside) == nil)  // one press, one click
  }

  @Test func `the box goes when the link it names is no longer there`() throws {
    let safe = try area("https://docs.apple.com/safe")
    let evil = try area("https://evil.example/steal")
    #expect(PointedLink.box(for: safe, in: [safe, evil]) == safe)
    #expect(PointedLink.box(for: safe, in: [evil]) == nil)
    #expect(PointedLink.box(for: nil, in: [evil]) == nil)
    // The same link somewhere else is not under the pointer either.
    #expect(PointedLink.box(for: safe, in: [try area("https://docs.apple.com/safe", x: 300)]) == nil)
  }

  @Test func `a link that took another's place is not opened before the box names it`() throws {
    let safe = try area("https://docs.apple.com/safe")
    let evil = try area("https://evil.example/steal")
    var pointed = drawn([evil], box: safe)
    pointed.press(at: inside)
    #expect(pointed.release(at: inside) == nil)

    pointed.draw([evil], box: evil)
    pointed.press(at: inside)
    #expect(pointed.release(at: inside) == evil.link)
  }

  @Test func `a link that changes while the button is down is not opened`() throws {
    let safe = try area("https://docs.apple.com/safe")
    let evil = try area("https://evil.example/steal")
    var pointed = drawn([safe], box: safe)
    pointed.press(at: inside)
    pointed.draw([evil], box: evil)
    #expect(pointed.release(at: inside) == nil)
  }

  @Test func `nothing opens without a box, or when the button comes up elsewhere`() throws {
    let one = try area("https://a.com")
    let other = try area("https://b.com", x: 200)
    var pointed = drawn([one, other], box: nil)
    pointed.press(at: inside)
    #expect(pointed.release(at: inside) == nil)

    pointed.draw([one, other], box: one)
    pointed.press(at: inside)
    #expect(pointed.release(at: CGPoint(x: 250, y: 10)) == nil)
    pointed.press(at: inside)
    #expect(pointed.release(at: CGPoint(x: 150, y: 10)) == nil)
  }

  @Test func `both lines of a wrapped link are the same link`() throws {
    let first = try area("https://a.com")
    let second = try area("https://a.com", x: 200)
    var pointed = drawn([first, second], box: first)
    #expect(pointed.area(at: CGPoint(x: 250, y: 10)) == second)
    pointed.press(at: inside)
    pointed.draw([first, second], box: second)
    #expect(pointed.release(at: CGPoint(x: 250, y: 10)) == first.link)
  }

  @Test func `the window is searched only when the pointer is over a link of this text`() throws {
    let link = try area("https://docs.apple.com/safe")
    let pointed = drawn([link], box: nil)
    var searches = 0
    func find(_ point: CGPoint, isOnTop: Bool = true) -> PointedLink.Area? {
      pointed.area(at: point) {
        searches += 1
        return isOnTop
      }
    }
    #expect(find(CGPoint(x: 500, y: 10)) == nil)
    #expect(searches == 0)
    #expect(find(inside) == link)
    #expect(find(inside, isOnTop: false) == nil)
    #expect(searches == 2)
  }
}
