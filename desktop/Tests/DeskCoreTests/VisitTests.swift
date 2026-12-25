import Foundation
import Testing

@testable import DeskCore

@MainActor @Suite(.timeLimit(.minutes(1))) struct VisitTests {
  private let test: TestDesk
  private var desk: Desk { test.desk }
  private let board: Board

  init() throws {
    test = try TestDesk()
    board = Board(test.desk, hub: test.hub) { _ in true }
  }

  /// Every project the hub was asked to follow; nil: none.
  private final class Followed { var projects: [String?] = [] }
  private let followed = Followed()

  private func visit(last: String? = nil) -> Visit {
    Visit(board, last: last) { [followed] in followed.projects.append($0) }
  }
  private func project(
    _ key: String, needs: Int = 0, _ change: (inout ProjectSummary) -> Void = { _ in }
  ) -> ProjectSummary { TestDesk.summary(key, needs: needs, change) }

  // MARK: which project

  @Test func `opens the project shown last`() {
    let visit = visit(last: "b")
    visit.apply(.projects([project("a", needs: 1), project("b")]))
    #expect(followed.projects.isEmpty)
    visit.open()
    #expect(desk.current == "b")
    #expect(followed.projects == ["b"])
  }

  @Test func `or the first with a waiting card, when the last one is gone`() {
    let visit = visit(last: "x")
    visit.apply(.projects([project("a"), project("b", needs: 2), project("c", needs: 3)]))
    visit.open()
    #expect(desk.current == "b")
  }

  @Test func `or the first, when no card waits`() {
    let visit = visit()
    visit.apply(.projects([project("a"), project("b")]))
    visit.open()
    #expect(desk.current == "a")
  }

  @Test func `a project whose cards can't be read comes last`() {
    let visit = visit(last: "a")
    visit.apply(.projects([project("a", needs: 1) { $0.unreadable = true }, project("b")]))
    visit.open()
    #expect(desk.current == "b")
  }

  @Test func `a window opened before the projects are known waits for them`() {
    let visit = visit()
    visit.open()
    #expect(desk.current == nil)
    visit.apply(.projects([]))
    #expect(desk.current == nil)
    visit.apply(.projects([project("a")]))
    #expect(desk.current == "a")
  }

  @Test func `projects that change don't switch the project, nor open one while closed`() {
    let visit = visit()
    visit.apply(.projects([project("a")]))
    #expect(desk.current == nil)
    visit.open()
    visit.apply(.projects([project("b", needs: 5), project("a")]))
    #expect(desk.current == "a")
    #expect(followed.projects == ["a"])
  }

  @Test func `a project that is gone makes room for another, without going round in circles`() {
    let visit = visit()
    visit.apply(.projects([project("a"), project("b")]))
    visit.open()
    visit.apply(.missing(project: "a"))
    #expect(desk.current == "b")
    visit.apply(.missing(project: "b"))
    #expect(desk.current == nil)
    #expect(followed.projects == ["a", "b"])
    visit.apply(.projects([project("a"), project("b")]))
    #expect(desk.current == "b")
  }

  @Test func `showing another project remembers it, and the one shown is not asked for again`() {
    let visit = visit()
    visit.apply(.projects([project("a"), project("b")]))
    visit.open()
    visit.show("b")
    visit.show("b")
    #expect(visit.last == "b")
    #expect(followed.projects == ["a", "b"])
  }

  @Test func `the cards can be asked for again`() {
    let visit = visit()
    visit.reload()
    visit.apply(.projects([project("a")]))
    visit.open()
    visit.reload()
    #expect(followed.projects == ["a", "a"])
    #expect(desk.current == "a")
  }

  // MARK: loading

  @Test func `loaded means that every card of this project has come`() throws {
    let visit = visit()
    visit.apply(.projects([project("a"), project("b")]))
    visit.open()
    #expect(!visit.isLoaded)
    visit.apply(.ready(project: "b"))
    #expect(!visit.isLoaded)
    for event in TestDesk.events([try TestDesk.card("x")], in: "a") { visit.apply(event) }
    #expect(visit.isLoaded)
    visit.show("b")
    #expect(!visit.isLoaded)
  }

  // MARK: leaving

  @Test func `the cards leave memory some time after closing, and what was written stays`()
    async throws
  {
    let visit = visit()
    visit.keep = .milliseconds(50)
    var left = 0
    visit.onLeave = { left += 1 }
    visit.apply(.projects([project("a")]))
    visit.open()
    for event in TestDesk.events([try TestDesk.card("x")], in: "a") { visit.apply(event) }
    board.write("Half a thought", on: try #require(desk.needs.first))
    board.foldDetails("x")
    visit.close()
    #expect(!visit.isOpen)
    #expect(desk.needs.count == 1)
    while desk.current != nil { try await Task.sleep(for: .milliseconds(5)) }
    #expect(desk.needs.isEmpty)
    #expect(!visit.isLoaded)
    #expect(left == 1)
    #expect(!board.hasDetailsOpen("x"))
    // Nothing is asked for when the hub comes back with the window closed.
    #expect(followed.projects == ["a", nil])
    #expect(desk.drafts["a", "x"].text == "Half a thought")
    visit.open()
    #expect(followed.projects == ["a", nil, "a"])
  }

  @Test func `opened again in time, the cards stay`() async throws {
    let visit = visit()
    visit.keep = .milliseconds(80)
    visit.apply(.projects([project("a")]))
    visit.open()
    for event in TestDesk.events([try TestDesk.card("x")], in: "a") { visit.apply(event) }
    visit.close()
    visit.open()
    try await Task.sleep(for: .milliseconds(200))
    #expect(desk.needs.count == 1)
    #expect(visit.isLoaded)
    #expect(followed.projects == ["a"])
  }

  @Test func `closing leaves the card that was written on`() throws {
    let visit = visit()
    visit.apply(.projects([project("a")]))
    visit.open()
    for event in TestDesk.events([try TestDesk.card("x")], in: "a") { visit.apply(event) }
    board.enter("x")
    var moved = try #require(desk.needs.first)
    moved.version += 1
    moved.status = .needsAgent
    visit.apply(.card(project: "a", moved))
    #expect(board.sections.map(\.title) == ["Needs you"])
    visit.close()
    #expect(board.sections.map(\.title) == ["Claude is working"])
  }

  @Test func `closing saves what was written at once`() throws {
    let visit = visit()
    visit.apply(.projects([project("a")]))
    visit.open()
    for event in TestDesk.events([try TestDesk.card("x")], in: "a") { visit.apply(event) }
    board.write("Kept", on: try #require(desk.needs.first))
    visit.close()
    let file = URL(filePath: test.folder.path).appending(path: "drafts.json")
    #expect(Drafts(file: file)["a", "x"].text == "Kept")
  }
}

@MainActor @Suite struct SightTests {
  private let test: TestDesk
  private var desk: Desk { test.desk }

  init() throws {
    test = try TestDesk()
    desk.current = "a"
  }

  @Test func `the desk knows which cards are on screen`() {
    let sight = Sight(desk)
    sight.appeared("x", in: "a")
    sight.appeared("y", in: "a")
    sight.disappeared("x", in: "a")
    #expect(desk.onScreen == ["y"])
  }

  @Test func `a card of the project before, gone late, doesn't hide one with the same id`() {
    let sight = Sight(desk)
    sight.appeared("x", in: "a")
    desk.current = "b"
    sight.appeared("x", in: "b")
    sight.disappeared("x", in: "a")
    #expect(desk.onScreen == ["x"])
  }

  @Test func `a card of the project before doesn't count as seen in the next one`() {
    let sight = Sight(desk)
    sight.appeared("x", in: "a")
    desk.current = "b"
    sight.appeared("y", in: "b")
    #expect(desk.onScreen == ["y"])
  }

  @Test func `a card whose new view comes before the old one goes is still on screen`() {
    let sight = Sight(desk)
    sight.appeared("x", in: "a")
    sight.appeared("x", in: "a")
    sight.disappeared("x", in: "a")
    #expect(desk.onScreen == ["x"])
    sight.disappeared("x", in: "a")
    sight.disappeared("x", in: "a")  // once too often
    #expect(desk.onScreen.isEmpty)
    sight.appeared("x", in: "a")
    #expect(desk.onScreen == ["x"])
  }

  @Test func `a window that is hidden shows nothing, and the same cards when it is back`() {
    let sight = Sight(desk)
    sight.appeared("x", in: "a")
    sight.appeared("y", in: "a")
    sight.isHidden = true
    #expect(desk.onScreen.isEmpty)
    sight.disappeared("y", in: "a")
    sight.appeared("z", in: "a")
    #expect(desk.onScreen.isEmpty)
    sight.isHidden = false
    #expect(desk.onScreen == ["x", "z"])
  }

  @Test func `a window that has closed says nothing more`() {
    let old = Sight(desk)
    old.appeared("x", in: "a")
    old.end()
    #expect(desk.onScreen.isEmpty)
    let new = Sight(desk)
    new.appeared("x", in: "a")
    old.disappeared("x", in: "a")
    #expect(desk.onScreen == ["x"])
  }

  @Test func `a card that could not be loaded is asked for once more`() async throws {
    let brief = try TestDesk.card(of: "brief-open", "x")
    for event in TestDesk.events([brief], in: "a") { desk.apply(event) }
    let sight = Sight(desk)
    sight.appeared("x", in: "a")
    while desk.errors["x"] == nil { await Task.yield() }
    sight.retry("x", in: "a")
    while desk.errors["x"] == nil { await Task.yield() }
    #expect(test.hub.asked == [.card(item: "x"), .card(item: "x")])
  }
}
