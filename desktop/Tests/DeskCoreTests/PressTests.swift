import CoreGraphics
import Testing

@testable import DeskCore

@Suite struct PressTests {
  private let start = ContinuousClock.now
  private let here = CGPoint(x: 700, y: 300)
  private let higher = CGPoint(x: 700, y: 120)

  /// Buttons that have been there for a while.
  private var settled: PressRule {
    var press = PressRule()
    press.lies(at: here, since: start - .seconds(10))
    return press
  }

  @Test func `a click on a button that stands still counts`() {
    #expect(settled.accepts(clicks: 1, at: start, in: ListMoves()))
  }

  @Test func `the second click of a double-click never does`() {
    #expect(!settled.accepts(clicks: 2, at: start, in: ListMoves()))
    #expect(!settled.accepts(clicks: 3, at: start, in: ListMoves()))
  }

  @Test func `nor does a click just after the button moved in the list`() {
    var press = settled
    press.lies(at: higher, since: start)
    #expect(!press.accepts(clicks: 1, at: start + .milliseconds(300), in: ListMoves()))
    #expect(press.accepts(clicks: 1, at: start + PressRule.pause, in: ListMoves()))
    // Told once more that it lies there.
    press.lies(at: higher, since: start + .seconds(1))
    #expect(press.accepts(clicks: 1, at: start + .seconds(1), in: ListMoves()))
  }

  @Test func `nor just after other buttons came in its place`() {
    var press = settled
    press.changed(at: start)
    #expect(!press.accepts(clicks: 1, at: start, in: ListMoves()))
  }

  @Test func `a button you scrolled to counts at once, though it was built only then`() {
    var press = PressRule()
    press.lies(at: here, since: start)
    var list = ListMoves()
    #expect(press.accepts(clicks: 1, at: start, in: list))
    list.rearranged(at: start - .seconds(1))
    #expect(press.accepts(clicks: 1, at: start, in: list))
  }

  @Test func `a button that comes because the cards changed does not`() {
    var press = PressRule()
    press.lies(at: here, since: start)
    var list = ListMoves()
    list.rearranged(at: start)
    #expect(!press.accepts(clicks: 1, at: start + .milliseconds(300), in: list))
    #expect(press.accepts(clicks: 1, at: start + PressRule.pause, in: list))
    // One that was there and stayed where it was is no new one.
    #expect(settled.accepts(clicks: 1, at: start, in: list))
  }

  @Test func `no click counts just after the list had to scroll back`() {
    var list = ListMoves()
    list.reaches(.init(offset: 700, end: 720), after: .init(offset: 900, end: 900), at: start)
    #expect(!settled.accepts(clicks: 1, at: start + .milliseconds(300), in: list))
    #expect(settled.accepts(clicks: 1, at: start + PressRule.pause, in: list))
  }

  @Test func `scrolling, and a change below what you see, stop no click`() {
    var list = ListMoves()
    list.reaches(.init(offset: 800, end: 900), after: .init(offset: 100, end: 900), at: start)
    list.reaches(.init(offset: 100, end: 900), after: .init(offset: 800, end: 900), at: start)
    // Past the end and back, as a trackpad does.
    list.reaches(.init(offset: 900, end: 900), after: .init(offset: 940, end: 900), at: start)
    list.reaches(.init(offset: 400, end: 700), after: .init(offset: 400, end: 900), at: start)
    list.reaches(.init(offset: 400, end: 950), after: .init(offset: 400, end: 700), at: start)
    #expect(settled.accepts(clicks: 1, at: start, in: list))
  }

  @Test func `a press without the pointer, as with VoiceOver, always counts`() {
    var press = settled
    press.changed(at: start)
    #expect(press.accepts(clicks: nil, at: start, in: ListMoves()))
  }
}

/// Clicks on a card's heading.
@Suite struct HeadingClickTests {
  private var clicks = HeadingClicks()

  @Test mutating func `one click folds an open card of the list, once no second one comes`() {
    #expect(clicks.click("a", count: 1, isBig: false, inList: true) == .foldSoon)
    #expect(clicks.click("a", count: 1, isBig: false, inList: false) == nil)
    #expect(clicks.click("a", count: 1, isBig: true, inList: true) == nil)
  }

  @Test(arguments: [true, false])
  mutating func `two make a card big, and small again`(_ inList: Bool) {
    _ = clicks.click("a", count: 1, isBig: false, inList: inList)
    #expect(clicks.click("a", count: 2, isBig: false, inList: inList) == .grow)
    _ = clicks.click("a", count: 1, isBig: true, inList: inList)
    #expect(clicks.click("a", count: 2, isBig: true, inList: inList) == .shrink)
  }

  @Test mutating func `a third one does nothing`() {
    _ = clicks.click("a", count: 1, isBig: false, inList: true)
    _ = clicks.click("a", count: 2, isBig: false, inList: true)
    #expect(clicks.click("a", count: 3, isBig: true, inList: true) == nil)
  }

  @Test mutating func `a second click counts only on the card of the first`() {
    // The list closed up in between, and another card lies there now.
    _ = clicks.click("a", count: 1, isBig: false, inList: true)
    #expect(clicks.click("b", count: 2, isBig: false, inList: true) == nil)
  }

  @Test mutating func `nor when the first was on something else, such as the arrows`() {
    _ = clicks.click("a", count: 1, isBig: false, inList: true)
    clicks.began(count: 1)
    #expect(clicks.click("a", count: 2, isBig: true, inList: true) == nil)
    // The second press of a double-click is no new beginning.
    _ = clicks.click("a", count: 1, isBig: false, inList: true)
    clicks.began(count: 2)
    #expect(clicks.click("a", count: 2, isBig: false, inList: true) == .grow)
  }
}
