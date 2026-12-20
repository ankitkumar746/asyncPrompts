import Testing

@testable import DeskCore

@Suite struct PressTests {
  private let start = ContinuousClock.now

  @Test func `a press on a button that stands still counts`() {
    var press = PressRule()
    press.moved(at: start)
    #expect(press.accepts(clicks: 1, at: start + .seconds(1)))
  }

  @Test func `the second click of a double-click never does`() {
    let press = PressRule()
    #expect(!press.accepts(clicks: 2, at: start))
    #expect(!press.accepts(clicks: 3, at: start))
  }

  @Test func `nor does a click just after the button came under the pointer`() {
    var press = PressRule()
    press.moved(at: start)
    #expect(!press.accepts(clicks: 1, at: start + .milliseconds(300)))
    #expect(press.accepts(clicks: 1, at: start + PressRule.pause))
    press.moved(at: start + .seconds(5))
    #expect(!press.accepts(clicks: 1, at: start + .seconds(5)))
  }

  @Test func `a press without the pointer, as with VoiceOver, always counts`() {
    var press = PressRule()
    press.moved(at: start)
    #expect(press.accepts(clicks: nil, at: start))
  }
}
