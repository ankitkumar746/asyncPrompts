import Foundation
import Testing

@testable import DeskCore

@Suite final class SwipeTests {
  private var swipe = Swipe()

  /// A finger movement in steps of 12 points, as a trackpad reports it.
  private func fingers(_ steps: Int, down: Bool = true, overText: Bool = false)
    -> [Swipe.Meaning]
  {
    (0..<steps).map { turn($0 == 0 ? .began : .moved, by: down ? 12 : -12, overText: overText) }
  }
  private func glide(_ steps: Int, overText: Bool = false) -> [Swipe.Meaning] {
    (0..<steps).map { _ in turn(.glide, by: 30, overText: overText) }
  }
  private func turn(
    _ part: Swipe.Part, by distance: CGFloat, at time: TimeInterval = 0, overText: Bool
  ) -> Swipe.Meaning { swipe.turn(part, by: distance, at: time, overText: overText) }
  private func flips(_ meanings: [Swipe.Meaning]) -> [Swipe.Meaning] {
    meanings.filter { $0 != .ignored }
  }

  @Test func `fingers down bring the next card, fingers up the last one`() {
    #expect(flips(fingers(6)) == [.flip(next: true)])
    #expect(flips(fingers(6, down: false)) == [.flip(next: false)])
  }

  @Test func `a small movement does nothing`() {
    #expect(flips(fingers(3)).isEmpty)
    #expect(flips(fingers(3)).isEmpty)  // Two small ones aren't a large one.
  }

  @Test func `one swipe, one card; swiping on brings more, but takes longer`() {
    #expect(flips(fingers(4 + 10)).count == 1)
    #expect(flips(fingers(4 + 11)).count == 2)
  }

  @Test func `the glide after lifting the fingers does nothing`() {
    _ = fingers(6)
    #expect(flips(glide(20)).isEmpty)
  }

  @Test func `over a long card, fingers and their glide scroll the card`() {
    #expect(fingers(20, overText: true).allSatisfy { $0 == .passedOn })
    #expect(glide(5, overText: true).allSatisfy { $0 == .passedOn })
  }

  @Test func `a swipe that brought a long card doesn't scroll it`() {
    _ = fingers(5)
    #expect(turn(.moved, by: 12, overText: true) == .ignored)
    #expect(flips(glide(20, overText: true)).isEmpty)
    #expect(turn(.began, by: 12, overText: true) == .passedOn)
  }

  // MARK: sideways, for wide code and tables

  private func slanted(_ steps: Int, by: CGFloat, across: CGFloat) -> [Swipe.Meaning] {
    (0..<steps).map {
      swipe.turn($0 == 0 ? .began : .moved, by: by, across: across, at: 0, overText: false)
    }
  }

  @Test func `a sideways swipe is for what lies there, with its glide`() {
    #expect(slanted(20, by: 0, across: 12).allSatisfy { $0 == .passedOn })
    #expect(glide(5).allSatisfy { $0 == .passedOn })
    #expect(flips(fingers(6)) == [.flip(next: true)])  // the next one counts anew
  }

  @Test func `a slanted swipe is what it mainly was when it began`() {
    #expect(slanted(20, by: 8, across: -12).allSatisfy { $0 == .passedOn })
    #expect(flips(slanted(8, by: 12, across: 8)) == [.flip(next: true)])
    // It stays so when it bends.
    _ = swipe.turn(.began, by: 2, across: 12, at: 0, overText: false)
    #expect(swipe.turn(.moved, by: 90, across: 0, at: 0, overText: false) == .passedOn)
  }

  @Test func `a swipe that begins without a movement is judged by the first one`() {
    #expect(swipe.turn(.began, by: 0, across: 0, at: 0, overText: false) == .ignored)
    #expect(swipe.turn(.moved, by: 1, across: 9, at: 0, overText: false) == .passedOn)
    #expect(swipe.turn(.began, by: 0, across: 0, at: 0, overText: false) == .ignored)
    #expect(swipe.turn(.moved, by: 40, across: 9, at: 0, overText: false) == .flip(next: true))
  }

  @Test func `a swipe that begins a little askew still flips`() {
    #expect(swipe.turn(.began, by: 0, across: 1, at: 0, overText: false) == .ignored)
    #expect(flips((1...6).map { _ in turn(.moved, by: 12, overText: false) }) == [.flip(next: true)])
  }

  @Test func `a wheel turned sideways flips nothing`() {
    #expect(swipe.turn(.wheel, by: 0, across: 5, at: 10, overText: false) == .passedOn)
    #expect(swipe.turn(.wheel, by: 5, across: 0, at: 20, overText: false) == .flip(next: true))
  }

  // A mouse wheel has no beginning and no end.
  private func wheel(_ time: TimeInterval, by: CGFloat = 1, overText: Bool = false)
    -> Swipe.Meaning
  { turn(.wheel, by: by, at: time, overText: overText) }

  @Test func `a mouse wheel flips one card at a time, and not too fast`() {
    #expect(wheel(10) == .flip(next: true))
    #expect(wheel(10.05) == .ignored)
    #expect(wheel(10.2) == .flip(next: true))
    #expect(wheel(11, by: -1) == .flip(next: false))
    #expect(wheel(12, by: 0) == .ignored)
  }

  @Test func `a mouse wheel scrolls a long card, unless it has just brought it`() {
    #expect(wheel(10, overText: true) == .passedOn)
    #expect(wheel(20) == .flip(next: true))
    #expect(wheel(20.1, overText: true) == .ignored)
    #expect(wheel(21, overText: true) == .passedOn)
  }
}

@Suite final class KeyRuleTests {
  private let start = ContinuousClock.now
  private var keys = KeyRule()
  private func accepts(_ key: KeyRule.Key, at time: ContinuousClock.Instant) -> Bool {
    keys.accepts(key, at: time)
  }

  @Test func `keys count while no card comes by itself`() {
    for key in [KeyRule.Key.answer, .flip, .other] { #expect(accepts(key, at: start)) }
  }

  @Test func `a card that came by itself can't be answered at once, but turned`() {
    keys.cardCame(at: start, whileWriting: false)
    #expect(!accepts(.answer, at: start + .milliseconds(300)))
    #expect(accepts(.flip, at: start + .milliseconds(300)))
    #expect(accepts(.answer, at: start + PressRule.pause))
  }

  @Test func `what you type on for the card that has gone does nothing to the next`() {
    keys.cardCame(at: start, whileWriting: true)
    for tenth in stride(from: 1, to: 20, by: 3) {
      #expect(!accepts(.other, at: start + .milliseconds(100 * tenth)))
    }
    #expect(!accepts(.answer, at: start + .milliseconds(2000)))
    #expect(!accepts(.flip, at: start + .milliseconds(2300)))
    // You have stopped typing.
    #expect(accepts(.flip, at: start + .milliseconds(2300) + PressRule.pause))
    #expect(accepts(.answer, at: start + .milliseconds(2800)))
  }
}
