import Foundation
import Testing

@testable import DeskCore

/// "All": the cards of every project at once.
@MainActor @Suite(.timeLimit(.minutes(1))) struct AllProjectsTests {
  private let test: TestDesk
  private var desk: Desk { test.desk }
  private var hub: ScriptedHub { test.hub }
  private let board: Board
  private let visit: Visit
  private final class Followed { var projects: [String?] = [] }
  private let followed = Followed()

  init() throws {
    test = try TestDesk()
    board = Board(test.desk, hub: test.hub, arrangement: .all) { _ in true }
    visit = Visit(board, last: "shop") { [followed] in followed.projects.append($0) }
    visit.keep = .zero
    visit.apply(.projects([TestDesk.summary("shop", needs: 2), TestDesk.summary("blog", needs: 1)]))
    visit.open()
  }

  private static func card(_ id: String, _ priority: Int?, _ change: (inout Item) -> Void = { _ in })
    throws -> Item
  {
    try TestDesk.fresh(id) {
      $0.humanPriority = priority
      change(&$0)
    }
  }
  private func load(_ projects: (String, [Item])...) {
    for (project, items) in projects {
      TestDesk.events(items, in: project).forEach(visit.apply)
    }
    visit.apply(.ready(project: Desk.all))
  }
  /// "name" is in both projects.
  private func loadBoth() throws {
    load(
      ("blog", [try Self.card("name", 1), try Self.card("theme", nil)]),
      ("shop", [try Self.card("name", 1), try Self.card("pay", 2)]))
  }
  private var shown: [String] { board.sections.flatMap(\.items).map(\.id) }

  // MARK: which cards

  @Test func `with a priority chosen, its cards from every project show, by project`() throws {
    visit.showAll(true)
    #expect(followed.projects == ["shop", Desk.all])
    try loadBoth()
    #expect(visit.isLoaded)
    desk.filter = [1]
    #expect(shown == ["shop/name", "blog/name"])
    desk.filter = [1, 2]
    #expect(shown == ["shop/name", "shop/pay", "blog/name"])
    desk.filter = [3]  // Without a priority: it must not be hidden for good.
    #expect(shown == ["blog/theme"])
  }

  @Test func `with no priority chosen, nothing shows, and the window says why`() throws {
    visit.showAll(true)
    let words = "Pick P1, P2 or P3 to see those cards from every project."
    #expect(Headline(desk, hub: .live, isLoaded: false).instead == words)
    try loadBoth()
    #expect(shown.isEmpty)
    for arrangement in [Arrangement.all, .stack] {
      board.show(arrangement)
      #expect(board.isEmpty)
      let headline = Headline(
        desk, hub: .live, isLoaded: true, in: arrangement, isEmpty: board.isEmpty)
      #expect(headline == Headline(title: "Three things need you", instead: words))
    }
    load(("blog", [try Self.card("name", 1)]), ("shop", [try Self.card("name", 1)]))
    desk.filter = [3]
    let headline = Headline(desk, hub: .live, isLoaded: true, isEmpty: board.isEmpty)
    #expect(headline.instead == "No cards with this priority.")
  }

  @Test func `one project shows all its cards with no priority chosen, as before`() throws {
    visit.showAll(true)
    try loadBoth()
    visit.showAll(false)
    #expect(desk.current == "shop")
    load(("shop", [try Self.card("name", 1), try Self.card("pay", 2)]))
    #expect(shown == ["name", "pay"])
    #expect(desk.projectName(of: "name") == nil)
  }

  @Test func `each card says which project it is from`() throws {
    visit.showAll(true)
    try loadBoth()
    #expect(desk.projectName(of: "blog/name") == "blog")
    #expect(desk.project(of: "blog/name") == "blog")
  }

  @Test func `a project that starts or leaves brings or takes its cards`() throws {
    visit.showAll(true)
    try loadBoth()
    desk.filter = [1]
    visit.apply(
      .projects(["news", "blog"].map { TestDesk.summary($0) }))
    TestDesk.events([try Self.card("name", 1)], in: "news").forEach(visit.apply)
    #expect(shown == ["news/name", "blog/name"])
    #expect(desk.current == Desk.all)
  }

  @Test func `a project sent afresh leaves the others alone`() throws {
    visit.showAll(true)
    try loadBoth()
    desk.filter = [1, 2]
    TestDesk.events([try Self.card("pay", 2)], in: "shop").forEach(visit.apply)
    #expect(shown == ["shop/pay", "blog/name"])
    // One that never came can't be shown; the others are not missing.
    visit.apply(.cards(project: "shop", ids: ["pay", "lost"]))
    visit.apply(.card(project: "shop", try Self.card("pay", 2)))
    visit.apply(.ready(project: "shop"))
    #expect(desk.notShown == ["shop/lost"])
    #expect(shown == ["shop/pay", "blog/name"])
  }

  // MARK: answering

  @Test func `an answer goes to the card's own project, by its own id`() async throws {
    visit.showAll(true)
    try loadBoth()
    desk.filter = [1]
    let item = try #require(desk.needs.first { $0.id == "blog/name" })
    board.write("Corner", on: item)
    // The same words are there when you look at that project alone.
    #expect(desk.drafts["blog", "name"].text == "Corner")
    #expect(desk.drafts["shop", "name"].text.isEmpty)
    hub.answer = { _ in throw HubError(code: "gone", message: "") }
    await board.send("blog/name")
    #expect(hub.projects == ["blog"])
    guard case .reply("name", let input) = hub.asked.first else {
      Issue.record("not an answer: \(hub.asked)")
      return
    }
    #expect(input.text == "Corner")
    #expect(Array(desk.errors.keys) == ["blog/name"])

    hub.answer = { _ in
      var moved = try Self.card("name", 1)
      (moved.version, moved.status) = (99, .needsAgent)
      let card = String(decoding: try JSONEncoder().encode(moved), as: UTF8.self)
      return #"{"item":\#(card),"duplicate":false}"#
    }
    await board.send("blog/name")
    #expect(desk.errors.isEmpty)
    #expect(desk.working.map(\.id) == ["blog/name"])
    #expect(desk.drafts["blog", "name"].isEmpty)
  }

  @Test func `a card is loaded whole from its own project`() async throws {
    visit.showAll(true)
    let brief = try TestDesk.card(of: "brief-open", "name")
    load(("shop", []), ("blog", [brief]))
    hub.answer = { _ in
      let whole = try Self.card("name", 1) { $0.version = brief.version }
      return String(decoding: try JSONEncoder().encode(whole), as: UTF8.self)
    }
    desk.onScreen = ["blog/name"]
    while desk.needs.first?.isBrief != false { await Task.yield() }
    #expect(hub.asked == [.card(item: "name")])
    #expect(hub.projects == ["blog"])
    #expect(desk.needs.map(\.id) == ["blog/name"])
  }

  @Test func `whether an answer waits depends on the card's own session`() throws {
    visit.showAll(true)
    try loadBoth()
    let session = SessionInfo(
      id: "s", name: "s", startedAt: 1, delivery: .poll, listening: false, activity: .idle,
      ended: true)
    visit.apply(.session(project: "blog", session))
    #expect(desk.session(of: "blog/name")?.ended == true)
    #expect(desk.session(of: "shop/name") == nil)
  }

  @Test func `the web page opens at the card's project`() async throws {
    visit.showAll(true)
    try loadBoth()
    await board.openWebPage(from: "blog/name")
    #expect(hub.projects == ["blog"])
    #expect(board.webTrouble["blog/name"] != nil)
  }

  // MARK: turning it on and off

  @Test func `it stays on over closing, and is off when the app starts`() async throws {
    visit.showAll(true)
    #expect(visit.last == "shop")
    try loadBoth()
    desk.filter = [1]
    board.fold("blog/name")
    board.fields["blog/name/note"] = FieldPlace(cursor: 2..<2, scrolled: 3)
    visit.close()
    while desk.current != nil { try await Task.sleep(for: .milliseconds(1)) }
    visit.open()
    #expect(desk.current == Desk.all)
    try loadBoth()
    #expect(shown == ["shop/name", "blog/name"])
    #expect(board.isUnfolded(try #require(desk.needs.first { $0.id == "blog/name" })))
    #expect(board.fields["blog/name/note"]?.scrolled == 3)
    let next = Visit(board, last: visit.last) { _ in }
    #expect(!next.showsAll)
  }

  @Test func `choosing a project turns it off`() {
    visit.showAll(true)
    visit.show("blog")
    #expect(!visit.showsAll)
    #expect(desk.current == "blog")
    visit.showAll(true)
    visit.showAll(false)
    #expect(desk.current == "blog")
  }

  @Test func `a hub from before this can't do it, and the window says what helps`() {
    visit.showAll(true)
    desk.filter = [1]
    visit.apply(.missing(project: Desk.all))
    #expect(desk.current == Desk.all)
    #expect(visit.showsAll)
    #expect(
      Headline(desk, hub: .live, isLoaded: visit.isLoaded).instead
        == "Restart your Claude Code sessions to finish the update")
    visit.showAll(false)
    #expect(desk.current == "shop")
    #expect(!desk.hasNoAll)
  }

  // MARK: messages

  @Test func `a message goes to the project of the card in front`() throws {
    visit.showAll(true)
    board.show(.stack)
    #expect(desk.partner == "shop")
    try loadBoth()
    desk.filter = [1]
    #expect(board.slots.map(\.item.id) == ["shop/name", "blog/name"])
    #expect(desk.partner == "shop")
    desk.message = "To the shop"
    #expect(desk.drafts["shop", Drafts.message].text == "To the shop")
    board.flip(next: true)
    #expect(desk.partner == "blog")
    #expect(desk.message.isEmpty)
    // Not while you write one.
    desk.isMessaging = true
    board.flip(next: true)
    #expect(desk.partner == "blog")
    desk.isMessaging = false
    #expect(desk.partner == "shop")
  }

  @Test func `only the messages of that project show`() throws {
    visit.showAll(true)
    let kept = try Fixtures.card("prompt")
    load(("shop", [try Self.card("name", 1)]), ("blog", [kept]))
    #expect(desk.messages.isEmpty)
    board.use("blog/any")
    #expect(desk.messages.count == kept.thread.count)
    #expect(desk.messageCards == ["blog/\(kept.id)"])
  }

  @Test func `a card found from a message shows with its priority`() throws {
    visit.showAll(true)
    try loadBoth()
    desk.filter = [1]
    board.find("shop/pay")
    #expect(desk.filter == [1, 2])
    #expect(shown.contains("shop/pay"))
  }
}
