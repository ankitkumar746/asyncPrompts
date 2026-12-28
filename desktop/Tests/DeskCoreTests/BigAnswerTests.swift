import Foundation
import Testing

@testable import DeskCore

/// Where a big card is answered, and its options put out of the way of its text.
@MainActor @Suite(.timeLimit(.minutes(1))) struct BigAnswerTests {
  private let test: TestDesk
  private var desk: Desk { test.desk }
  private let board: Board
  private let visit: Visit

  init() throws {
    test = try TestDesk()
    board = Board(test.desk, hub: test.hub) { _ in true }
    visit = Visit(board, last: nil) { _ in }
    visit.keep = .zero
    visit.apply(.projects([TestDesk.summary(TestDesk.project)]))
    visit.open()
  }

  private func load(_ items: Item...) { TestDesk.events(items).forEach(visit.apply) }
  private func choice(_ id: String, _ change: (inout Item) -> Void = { _ in }) throws -> Item {
    try TestDesk.fresh(id) {
      $0.kind = .singleChoice
      $0.options = [
        Option(id: "one", label: "Stripe"), Option(id: "two", label: "Adyen"),
      ]
      $0.allowOther = true
      change(&$0)
    }
  }

  @Test func `the answer is below the text until you move it, for every card`() throws {
    var remembered: [AnswerPlace] = []
    board.onAnswerPlace = { remembered.append($0) }
    #expect(board.answerPlace == .below)
    board.moveAnswer()
    #expect(board.answerPlace == .right)
    board.moveAnswer()
    #expect(remembered == [.right, .below])
  }

  @Test func `hidden options stay hidden on their card, also when the window comes back`()
    async throws
  {
    let cards = (try choice("a"), try choice("b"))
    load(cards.0, cards.1)
    board.hideOptions("a")
    #expect(board.hidesOptions(cards.0))
    #expect(!board.hidesOptions(cards.1))
    visit.close()
    while desk.current != nil { try await Task.sleep(for: .milliseconds(1)) }
    visit.open()
    TestDesk.events([cards.0, cards.1]).forEach(visit.apply)
    #expect(board.hidesOptions(cards.0))
    board.hideOptions("a")
    #expect(!board.hidesOptions(cards.0))
  }

  @Test func `a number shows them again, so you see what you picked`() throws {
    let card = try choice("a")
    load(card)
    board.hideOptions("a")
    #expect(board.pick(number: 2) == "two")
    #expect(!board.hidesOptions(card))
    // One that picks nothing changes nothing.
    board.hideOptions("a")
    #expect(board.pick(number: 7) == nil)
    #expect(board.hidesOptions(card))
  }

  @Test func `they show when Claude changed them since you picked`() throws {
    let card = try choice("a")
    load(card)
    board.pick("one", on: card)
    board.hideOptions("a")
    var changed = card
    changed.version += 1
    changed.options = [Option(id: "three", label: "Mollie")]
    load(changed)
    #expect(!board.hidesOptions(changed))
  }

  @Test func `only a card with options to pick has any to hide`() throws {
    #expect(try choice("a").optionCount == 3)  // with "Other"
    #expect(try choice("a") { $0.allowOther = false }.optionCount == 2)
    #expect(
      try choice("a") {
        $0.kind = .suggestion
        $0.options = nil
        $0.allowOther = nil
      }.optionCount == 2)
    #expect(
      try choice("a") {
        $0.kind = .question
        $0.options = nil
        $0.allowOther = nil
      }.optionCount == 0)
  }

  @Test func `while they are hidden, a line says what is picked`() throws {
    let card = try choice("a") { $0.kind = .multiChoice }
    func words(_ draft: Draft, on item: Item) -> String? { Answer.pickedWords(draft, on: item) }
    #expect(words(Draft(), on: card) == nil)
    var draft = Draft()
    draft.picks = ["two", "one"]
    #expect(words(draft, on: card) == "Picked: Stripe, Adyen")
    draft.picks = [Answer.other]
    #expect(words(draft, on: card) == "Picked: Other")
    draft.other = " PayPal "
    #expect(words(draft, on: card) == "Picked: PayPal")
    let suggestion = try choice("b") { $0.kind = .suggestion }
    var verdict = Draft()
    verdict.verdict = .reject
    #expect(words(verdict, on: suggestion) == "Picked: Reject")
  }
}
