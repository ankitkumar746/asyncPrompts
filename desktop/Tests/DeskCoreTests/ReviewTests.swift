import Foundation
import Testing

@testable import DeskCore

/// Cards Claude wants to close, if you agree.
@MainActor @Suite(.timeLimit(.minutes(1))) struct ReviewTests {
  private let test: TestDesk
  private var desk: Desk { test.desk }
  private let board: Board

  init() throws {
    test = try TestDesk()
    board = Board(test.desk, hub: test.hub) { _ in true }
    desk.current = TestDesk.project
  }

  private func load(_ items: [Item], in project: String = TestDesk.project) {
    for event in TestDesk.events(items, in: project) { board.apply(event) }
  }
  private func card(
    _ id: String, _ priority: Int? = nil, closedBy author: Author? = nil, later: Bool? = nil
  ) throws -> Item {
    try TestDesk.fresh(id) {
      $0.humanPriority = priority
      $0.later = later
      if let author { $0.resolution = Resolution(state: .proposed, by: author) }
    }
  }
  private var list: [String] { board.sections.flatMap(\.items).map(\.id) }

  @Test func `Review shows only what Claude wants to close`() throws {
    load([
      try card("a", 1), try card("b", 2, closedBy: .agent), try card("c", closedBy: .human),
      try card("d", closedBy: .agent, later: true),
    ])
    for arrangement in [Arrangement.stack, .all] {
      board.show(arrangement)
      func shown(_ filter: Set<Int>) -> [String] {
        desk.filter = filter
        return arrangement == .stack ? board.slots.map(\.item.id) : list
      }
      #expect(shown([Desk.review]) == ["b"])
      #expect(shown([1, Desk.review]) == ["a", "b"])
      #expect(shown([2]) == ["b"])
      #expect(shown([Desk.later]) == ["d"])
      #expect(shown([]) == ["a", "b", "c"])
    }
    #expect(desk.toReview.map(\.id) == ["b"])
  }

  @Test func `one that Claude proposes to close comes in, and leaves the count once closed`() throws {
    load([try card("a"), try card("b")])
    board.show(.all)
    desk.filter = [Desk.review]
    #expect(list.isEmpty)
    var item = try card("a", closedBy: .agent)
    item.version += 1
    board.apply(.card(project: TestDesk.project, item))
    #expect(list == ["a"])
    #expect(desk.toReview.map(\.id) == ["a"])
    item.version += 1
    item.status = .resolved
    item.resolution.state = .resolved
    board.apply(.card(project: TestDesk.project, item))
    #expect(desk.toReview.isEmpty)
  }

  @Test func `with every project shown, Review has those of each`() throws {
    desk.apply(.projects([TestDesk.summary("shop"), TestDesk.summary("blog")]))
    desk.current = Desk.all
    load([try card("a", closedBy: .agent), try card("b", 1)], in: "shop")
    load([try card("a", closedBy: .agent)], in: "blog")
    board.apply(.ready(project: Desk.all))
    board.show(.all)
    desk.filter = [Desk.review]
    #expect(list == ["shop/a", "blog/a"])
  }

  @Test func `Review says when there is nothing to agree to`() throws {
    desk.apply(.projects([TestDesk.summary(TestDesk.project, needs: 1)]))
    load([try card("a")])
    desk.filter = [Desk.review]
    for arrangement in [Arrangement.stack, .all] {
      board.show(arrangement)
      let headline = Headline(
        desk, hub: .live, isLoaded: true, in: arrangement, isEmpty: board.isEmpty)
      #expect(headline.instead == "No card waits for you to agree and close it.")
    }
  }
}
