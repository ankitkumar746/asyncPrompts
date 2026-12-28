import CoreGraphics
import Testing

@testable import DeskCore

@Suite struct InfoBoxTests {
  private let places: [InfoSpot: CGRect] = [
    .project: CGRect(x: 100, y: 100, width: 120, height: 30),
    .priority(1): CGRect(x: 400, y: 100, width: 40, height: 26),
    .priority(2): CGRect(x: 440, y: 100, width: 50, height: 26),
  ]
  private let box = CGRect(x: 100, y: 145, width: 260, height: 60)

  private func spot(_ x: CGFloat, _ y: CGFloat, shown: InfoSpot? = nil) -> InfoSpot? {
    InfoBox.spot(
      at: CGPoint(x: x, y: y), in: places, shown: shown, box: shown == .project ? box : nil)
  }

  @Test func `names what is under the pointer`() {
    #expect(spot(110, 110) == .project)
    #expect(spot(410, 110) == .priority(1))
    #expect(spot(450, 110) == .priority(2))
    #expect(spot(300, 300) == nil)
    #expect(InfoBox.spot(at: nil, in: places, shown: .project, box: box) == nil)
  }

  @Test func `a card's time is named too, but not over the bar`() {
    let time = InfoSpot.created(card: "a", words: "Created 11:28 PM", isBig: false)
    var all = places
    all[time] = CGRect(x: 380, y: 100, width: 60, height: 300)
    #expect(InfoBox.spot(at: CGPoint(x: 410, y: 300), in: all, shown: nil, box: nil) == time)
    #expect(InfoBox.spot(at: CGPoint(x: 410, y: 110), in: all, shown: nil, box: nil) == .priority(1))
    #expect(time.words == "Created 11:28 PM")
  }

  @Test func `the project's box stays while the pointer is on it or on its way there`() {
    #expect(spot(300, 180, shown: .project) == .project)
    #expect(spot(150, 138, shown: .project) == .project)
    #expect(spot(300, 180) == nil)  // Nothing lies there before it is shown.
    #expect(spot(300, 300, shown: .project) == nil)
    #expect(spot(410, 110, shown: .project) == .priority(1))
  }

  @Test func `every box says what it is about`() {
    #expect(
      InfoSpot.every.map(\.words) == [
        "Project", "Cards from All Projects", "Claude is working", "Resolved",
        "Light or Dark", "Quit asyncPrompts on the desktop (⌘Q)",
        "Message Claude (/)", "Claude Wants to Close", "Put Aside for Later", "Highest Priority",
        "Medium Priority", "Low Priority",
      ])
  }
}
