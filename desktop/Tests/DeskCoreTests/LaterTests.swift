import Foundation
import Testing

@testable import DeskCore

/// Cards you put aside for later.
@MainActor @Suite(.timeLimit(.minutes(1))) struct LaterTests {
  private let test: TestDesk
  private var desk: Desk { test.desk }
  private let board: Board
  private var project: String { TestDesk.project }

  init() throws {
    test = try TestDesk()
    board = Board(test.desk, hub: test.hub) { _ in true }
    desk.current = TestDesk.project
  }

  private func load(_ items: [Item], in project: String = TestDesk.project) {
    for event in TestDesk.events(items, in: project) { board.apply(event) }
  }
  private func card(_ id: String, _ priority: Int? = nil, later: Bool? = nil) throws -> Item {
    try TestDesk.fresh(id) {
      $0.humanPriority = priority
      $0.later = later
    }
  }
  private var stack: [String] { board.slots.map(\.item.id) }
  private var list: [String] { board.sections.flatMap(\.items).map(\.id) }
  private func headline(_ arrangement: Arrangement) -> Headline {
    board.show(arrangement)
    return Headline(
      desk, hub: .live, isLoaded: true, in: arrangement, isEmpty: board.isEmpty)
  }
  /// The hub does what it is asked, and tells of it before it answers, or only answers.
  private func obey(telling: Bool = true) {
    test.hub.answer = { [desk, board, project] action in
      guard case .later(let id, let later) = action,
        var item = (desk.needs + desk.working).first(where: { $0.id == id })
      else { throw Unexpected() }
      item.version += 1
      item.later = later ? true : nil
      if telling { board.apply(.card(project: project, item)) }
      return #"{"item":\#(String(decoding: try JSONEncoder().encode(item), as: UTF8.self))}"#
    }
  }

  // MARK: where they show

  @Test func `a card put aside shows only under Later, whatever its priority`() throws {
    load([try card("a", 1), try card("b", 1, later: true), try card("c"), try card("d", later: true)])
    for arrangement in [Arrangement.stack, .all] {
      board.show(arrangement)
      func shown(_ filter: Set<Int>) -> [String] {
        desk.filter = filter
        return arrangement == .stack ? stack : list
      }
      #expect(shown([]) == ["a", "c"])
      #expect(shown([1]) == ["a"])
      #expect(shown([3]) == ["c"])
      #expect(shown([Desk.later]) == ["b", "d"])
      #expect(shown([1, Desk.later]) == ["a", "b", "d"])
    }
    #expect(desk.putAside.map(\.id) == ["b", "d"])
  }

  @Test func `a closed card is never under Later`() throws {
    load([try card("a", later: true), try card("b")])
    var closed = try card("a", later: true)
    closed.version += 1
    closed.status = .resolved
    board.apply(.card(project: project, closed))
    #expect(desk.putAside.isEmpty)
    #expect(desk.shows(closed))
  }

  @Test func `a brief card says it is put aside too`() throws {
    let brief = try Fixtures.card("brief-later")
    #expect(brief.isBrief && brief.later == true)
    #expect(try Fixtures.card("brief-open").later == nil)
  }

  @Test func `with every project shown, Later has those of each`() throws {
    desk.apply(.projects([TestDesk.summary("shop"), TestDesk.summary("blog")]))
    desk.current = Desk.all
    load([try card("a", 1, later: true), try card("b", 1)], in: "shop")
    load([try card("a", later: true)], in: "blog")
    board.apply(.ready(project: Desk.all))
    board.show(.all)
    desk.filter = [Desk.later]
    #expect(list == ["shop/a", "blog/a"])
    desk.filter = [1]
    #expect(list == ["shop/b"])
  }

  @Test func `a card you follow a message to is shown, put aside or not`() throws {
    load([try card("a"), try card("b", later: true)])
    board.find("b")
    #expect(stack == ["b"])
    board.find("a")
    #expect(stack.first == "a")
  }

  // MARK: putting aside

  @Test(arguments: [true, false])
  func `it leaves the stack when you put it aside, and comes back`(telling: Bool) async throws {
    load([try card("a", 1), try card("b", 1)])
    desk.filter = [1]
    obey(telling: telling)
    board.write("not yet", on: try #require(desk.needs.first))
    await board.putAside("a", true)
    #expect(test.hub.asked == [.later(item: "a", true)])
    #expect(stack == ["b"])
    #expect(board.cursor == nil)
    #expect(desk[draft: "a"].text == "not yet")  // for when you are back

    desk.filter = [Desk.later]
    #expect(stack == ["a"])
    await board.putAside("a", false)
    #expect(stack.isEmpty)
    desk.filter = []
    #expect(Set(stack) == ["a", "b"])
  }

  @Test func `it leaves the list too, also while its text is scrolled`() async throws {
    load([try card("a"), try card("b")])
    board.show(.all)
    board.reads("a", true)
    obey()
    await board.putAside("a", true)
    #expect(list == ["b"])
    #expect(!board.isWriting)
  }

  @Test func `a big card that is put aside is not big any more`() async throws {
    load([try card("a"), try card("b")])
    board.grow("a")
    obey()
    await board.putAside("a", true)
    #expect(board.big == nil)
    #expect(stack == ["b"])
  }

  @Test func `a second press asks nothing, while the first is on its way or after`() async throws {
    load([try card("a")])
    obey()
    var second: Task<Void, Never>?
    test.hub.whileAsked = { [board] in
      second = second ?? Task.immediate { await board.putAside("a", true) }
    }
    await board.putAside("a", true)
    await second?.value
    await board.putAside("a", true)
    #expect(test.hub.asked.count == 1)
  }

  @Test func `when that fails, the card stays and says why`() async throws {
    load([try card("a")])
    test.hub.answer = { _ in throw HubError(code: "gone", message: "") }
    await board.putAside("a", true)
    #expect(stack == ["a"])
    #expect(desk.errors["a"] == "asyncPrompts can't be reached. Try again.")

    // A hub from before there was a Later doesn't know the word.
    test.hub.answer = { _ in throw HubError(code: "invalid", message: "") }
    await board.putAside("a", true)
    #expect(desk.errors["a"] == TabStatus(hub: .hubTooOld).note)

    obey()
    await board.putAside("a", true)
    #expect(desk.errors.isEmpty)
  }

  // MARK: words

  @Test func `the window says where the cards are when all are put aside`() throws {
    let words = "You are all caught up. What you put aside is under Later."
    desk.apply(.projects([TestDesk.summary(project)]))
    load([try card("a", later: true)])
    for arrangement in [Arrangement.stack, .all] {
      desk.filter = []
      #expect(headline(arrangement) == Headline(title: "Nothing needs you", instead: words))
      desk.filter = [2]
      #expect(headline(arrangement).instead == "No cards with this priority.")
      desk.filter = [Desk.later]
      #expect(headline(arrangement).instead == nil)
    }
  }

  @Test func `Later is empty until you put something there`() throws {
    desk.apply(.projects([TestDesk.summary(project, needs: 1)]))
    load([try card("a")])
    desk.filter = [Desk.later]
    for arrangement in [Arrangement.stack, .all] {
      #expect(headline(arrangement).instead == "Nothing is put aside for later.")
    }
  }
}
