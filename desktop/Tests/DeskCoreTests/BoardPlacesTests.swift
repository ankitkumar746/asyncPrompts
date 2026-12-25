import CoreGraphics
import Foundation
import Testing

@testable import DeskCore

/// What you had open, and how far you had read, once the window comes back.
@MainActor @Suite(.timeLimit(.minutes(1))) struct BoardPlacesTests {
  private let test: TestDesk
  private var desk: Desk { test.desk }
  private let board: Board
  private let visit: Visit

  init() throws {
    test = try TestDesk()
    board = Board(test.desk, hub: test.hub, arrangement: .all) { _ in true }
    visit = Visit(board, last: nil) { _ in }
    visit.keep = .zero
    visit.apply(.projects([TestDesk.summary(TestDesk.project), TestDesk.summary("other")]))
    visit.open()
  }

  private func load(_ items: Item..., in project: String = TestDesk.project) {
    for event in TestDesk.events(items, in: project) { visit.apply(event) }
  }
  private func isOpen(_ id: String) throws -> Bool {
    board.isUnfolded(try #require((desk.needs + desk.working + desk.resolved).first { $0.id == id }))
  }
  /// Until the cards have left memory, then opens the window again.
  private func closeAndOpen(_ items: Item...) async throws {
    visit.close()
    while desk.current != nil { try await Task.sleep(for: .milliseconds(1)) }
    visit.open()
    for event in TestDesk.events(items) { visit.apply(event) }
  }

  @Test func `opened cards and details are open again`() async throws {
    let cards = (try TestDesk.card("a"), try TestDesk.card("b"))
    load(cards.0, cards.1)
    board.fold("a")
    board.foldDetails("b")
    try await closeAndOpen(cards.0, cards.1)
    #expect(try isOpen("a"))
    #expect(try !isOpen("b"))
    #expect(board.hasDetailsOpen("b"))
    #expect(!board.hasDetailsOpen("a"))
    #expect(board.inUse == nil)
  }

  @Test func `so are the earlier messages`() async throws {
    let card = try TestDesk.card("a") { card in
      let first = card.thread[0]
      card.thread = (0...30).map {
        var message = first
        (message.seq, message.author, message.text) = ($0, .agent, "\($0)")
        return message
      }
    }
    load(card)
    board.showEarlier(card)
    let shown = board.talk(on: card).shown.count
    #expect(shown > 1)
    try await closeAndOpen(card)
    #expect(board.talk(on: card).shown.count == shown)
  }

  @Test func `a text is where you left it, in each way to read it`() async throws {
    let card = try TestDesk.card("a")
    load(card)
    board.reads("a", at: 120, in: .list)
    board.reads("a", at: 300, in: .big)
    try await closeAndOpen(card)
    #expect(board.place(in: "a", .list) == 120)
    #expect(board.place(in: "a", .big) == 300)
    #expect(board.place(in: "a", .stack) == 0)
    board.reads("a", at: 0, in: .list)
    try await closeAndOpen(card)
    #expect(board.place(in: "a", .list) == 0)
  }

  @Test func `a card you were reading in the list is open again`() async throws {
    let card = try TestDesk.card("a")
    load(card)
    board.reads("a", true)
    #expect(try isOpen("a"))
    try await closeAndOpen(card)
    #expect(try isOpen("a"))
  }

  @Test func `the card you turned away from begins at its top again`() throws {
    load(try TestDesk.fresh("a"), try TestDesk.fresh("b"))
    board.show(.stack)
    board.reads("a", at: 120, in: .stack)
    board.reads("a", at: 50, in: .big)
    board.flip(next: true)
    #expect(board.place(in: "a", .stack) == 0)
    #expect(board.place(in: "a", .big) == 50)
  }

  @Test func `each list is where you left it`() async throws {
    let card = try TestDesk.card("a")
    load(card)
    var there: ListPlace? = ListPlace(card: "a", above: 40)
    board.findListPlace = { there }
    board.show(.stack)
    there = nil  // the stack has none
    board.show(.all)
    #expect(board.listPlace == ListPlace(card: "a", above: 40))
    there = ListPlace(card: "a", above: 70)
    try await closeAndOpen(card)
    #expect(board.listPlace == ListPlace(card: "a", above: 70))
    there = nil  // back at the top
    try await closeAndOpen(card)
    #expect(board.listPlace == nil)
  }

  @Test func `the cursor's place in a field is kept`() async throws {
    let card = try TestDesk.card("a")
    load(card)
    let place = FieldPlace(cursor: 3..<5, scrolled: 40)
    board.fields["a/note"] = place
    try await closeAndOpen(card)
    #expect(board.fields["a/note"] == place)
    visit.show("other")
    #expect(board.fields["a/note"] == nil)
    visit.show(TestDesk.project)
    #expect(board.fields["a/note"] == place)
  }

  @Test func `a big card is big again`() async throws {
    let card = try TestDesk.card("a")
    load(card)
    board.grow("a")
    try await closeAndOpen(card)
    #expect(board.big?.id == "a")
  }

  @Test func `not one that left in the meantime`() async throws {
    let cards = (try TestDesk.fresh("a"), try TestDesk.fresh("b"))
    load(cards.0, cards.1)
    board.show(.stack)
    board.grow("a")
    try await closeAndOpen(cards.1)
    #expect(board.big == nil)
    load(cards.0, cards.1)
    #expect(board.big == nil)
  }

  @Test func `each project has its own`() throws {
    let card = try TestDesk.card("a")
    load(card)
    board.fold("a")
    board.foldDetails("a")
    visit.show("other")
    load(card, in: "other")
    #expect(try !isOpen("a"))
    #expect(!board.hasDetailsOpen("a"))
    visit.show(TestDesk.project)
    load(card)
    #expect(try isOpen("a"))
    #expect(board.hasDetailsOpen("a"))
  }

  @Test func `a card that no longer waits for you is folded, as it would be before your eyes`()
    async throws
  {
    let card = try TestDesk.card("a")
    load(card)
    board.fold("a")
    try await closeAndOpen(try TestDesk.card("a") { $0.status = .needsAgent })
    #expect(try !isOpen("a"))
  }

  @Test func `but not with words you have not sent`() async throws {
    let card = try TestDesk.card("a")
    load(card)
    board.fold("a")
    board.write("Half a tho", on: card)
    try await closeAndOpen(try TestDesk.card("a") { $0.status = .needsAgent })
    #expect(try isOpen("a"))
  }

  @Test func `one that you opened while Claude had it stays open`() async throws {
    let card = try TestDesk.card("a") { $0.status = .needsAgent }
    load(card)
    board.fold("a")
    try await closeAndOpen(card)
    #expect(try isOpen("a"))
  }

  @Test func `nothing is kept of cards that are gone`() async throws {
    let card = try TestDesk.card("a")
    load(card)
    board.fold("a")
    board.foldDetails("a")
    board.reads("a", at: 120, in: .list)
    board.fields["a/note"] = FieldPlace(cursor: 1..<1, scrolled: 0)
    try await closeAndOpen(try TestDesk.card("b"))
    load(card)
    #expect(try !isOpen("a"))
    #expect(!board.hasDetailsOpen("a"))
    #expect(board.place(in: "a", .list) == 0)
    #expect(board.fields["a/note"] == nil)
  }

  @Test func `closing before the cards have come loses nothing`() async throws {
    let card = try TestDesk.card("a")
    load(card)
    board.fold("a")
    visit.close()
    while desk.current != nil { try await Task.sleep(for: .milliseconds(1)) }
    visit.open()
    try await closeAndOpen(card)
    #expect(try isOpen("a"))
  }
}
