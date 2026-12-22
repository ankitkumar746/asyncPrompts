import Foundation
import Testing

@testable import DeskCore

@MainActor @Suite(.timeLimit(.minutes(1))) struct BoardTests {
  private let test: TestDesk
  private var desk: Desk { test.desk }
  private let board: Board
  private final class Browser {
    var opened: [URL] = []
    var works = true
  }
  private let browser = Browser()

  init() throws {
    test = try TestDesk()
    board = Board(test.desk, hub: test.hub, arrangement: .all) { [browser] in
      browser.opened.append($0)
      return browser.works
    }
    desk.current = TestDesk.project
  }

  private func load(_ items: Item...) {
    for event in TestDesk.events(items) { board.apply(event) }
  }
  private func held(_ id: String) throws -> Item {
    try #require((desk.needs + desk.working + desk.resolved).first { $0.id == id })
  }
  private func change(_ id: String, _ change: (inout Item) -> Void) throws {
    var item = try held(id)
    item.version += 1
    change(&item)
    board.apply(.card(project: TestDesk.project, item))
  }
  /// The answers that were sent.
  private var answers: [ReplyInput] {
    test.hub.asked.compactMap { if case .reply(_, let input) = $0 { input } else { nil } }
  }

  // MARK: folding

  @Test func `in a list every card is a line until you open it`() throws {
    load(
      try TestDesk.card("a"), try TestDesk.card("b") { $0.status = .needsAgent },
      try TestDesk.card(of: "brief", "c"))
    #expect(try ["a", "b", "c"].map { board.isUnfolded(try held($0)) } == [false, false, false])
    board.fold("a")
    #expect(board.isUnfolded(try held("a")))
    board.fold("a")
    #expect(!board.isUnfolded(try held("a")))
    board.fold("b")
    #expect(board.isUnfolded(try held("b")))
    board.fold("b")
    #expect(!board.isUnfolded(try held("b")))
  }

  @Test func `an open card folds when Claude has it, and comes back as a line`() throws {
    load(try TestDesk.card("a"), try TestDesk.card("b"))
    board.fold("a")
    try change("b") { $0.title = "Another" }
    #expect(board.isUnfolded(try held("a")))
    try change("a") { $0.status = .needsAgent }
    #expect(!board.isUnfolded(try held("a")))
    try change("a") { $0.status = .needsHuman }
    #expect(!board.isUnfolded(try held("a")))
  }

  @Test func `a card you fold keeps its words, and is not sent unseen`() throws {
    load(try TestDesk.card("a"), try TestDesk.card("b"))
    board.fold("a")
    board.write("Half a tho", on: try held("a"))
    board.fold("a")
    #expect(!board.isUnfolded(try held("a")))
    #expect(test.desk[draft: "a"].text == "Half a tho")
    #expect(board.marked == nil)
  }

  @Test func `a card Claude starts on while you write stays open, with your words`() throws {
    load(try TestDesk.card("a"), try TestDesk.card("b"))
    board.write("Wait, also", on: try held("a"))
    try change("a") { $0.status = .needsAgent }
    try change("b") { $0.status = .needsAgent }
    #expect(board.isUnfolded(try held("a")))
    #expect(!board.isUnfolded(try held("b")))
    // Folded by you, it stays folded when something else about it changes.
    board.fold("a")
    try change("a") { $0.title = "Another" }
    #expect(!board.isUnfolded(try held("a")))
  }

  /// Messages with these numbers, from Claude or, where it says so, from the human.
  private func say(_ seqs: ClosedRange<Int>, by human: Set<Int> = []) -> [Message] {
    seqs.map {
      Message(
        id: "m\($0)", seq: $0, author: human.contains($0) ? .human : .agent, event: .reply, at: $0,
        text: "x")
    }
  }
  private func shown(_ id: String) throws -> [Int] {
    board.talk(on: try held(id)).shown.map(\.seq)
  }

  @Test func `earlier messages come in steps and stay, and all is folded again after forget`()
    throws
  {
    load(try TestDesk.card("a") { $0.thread = say(0...50) })
    board.foldDetails("a")
    board.showEarlier(try held("a"))
    #expect(try shown("a") == Array(30...50))
    try change("a") { $0.thread += say(51...53) }
    #expect(try shown("a") == Array(30...53))
    board.showEarlier(try held("a"))
    #expect(try shown("a") == Array(10...53))
    for _ in 1...3 { board.showEarlier(try held("a")) }
    #expect(board.talk(on: try held("a")).folded == 0)
    #expect(board.hasDetailsOpen("a"))
    board.use("a")
    board.forget()
    #expect(!board.hasDetailsOpen("a"))
    #expect(try shown("a") == [53])
    #expect(board.inUse == nil)
  }

  @Test func `what was shown as the latest of one side stays too once you opened more`() throws {
    load(
      try TestDesk.card("a") { $0.thread = say(0...3, by: [2, 3]) },
      try TestDesk.card("b") { $0.thread = say(0...50, by: [1]) })
    #expect(try shown("a") == [1, 3])
    board.showEarlier(try held("a"))
    board.showEarlier(try held("b"))
    try change("a") { $0.thread += say(4...4) }
    try change("b") { $0.thread += say(51...51, by: [51]) }
    #expect(try shown("a") == [1, 2, 3, 4])
    #expect(try shown("b") == [1] + Array(30...51))
  }

  @Test func `what you have begun to read stays, and all that comes after it`() throws {
    load(
      try TestDesk.card("a") { $0.thread = say(0...9) }, try TestDesk.card("b") { $0.thread = say(0...0) })
    board.reads("a", true)
    board.reads("b", true)
    try change("a") { $0.thread += say(10...12) }
    try change("b") { $0.thread += say(1...2) }
    #expect(try shown("a") == [9, 10, 11, 12])
    #expect(try shown("b") == [1, 2])
    board.reads("a", false)
    #expect(try shown("a") == [9, 10, 11, 12])
    #expect(board.talk(on: try held("a")).folded == 8)
  }

  @Test func `a proposal open when you begin to read stays once it is answered`() throws {
    load(
      try TestDesk.card("a") {
        $0.thread = say(0...3)
        $0.thread[3].event = .propose
        $0.resolution = Resolution(state: .proposed, by: .agent)
      })
    #expect(try shown("a") == [2])
    board.reads("a", true)
    #expect(try shown("a") == [2])
    try change("a") {
      $0.resolution = Resolution(state: .open)
      $0.thread += say(4...5, by: [4])
    }
    #expect(try shown("a") == [2, 3, 4, 5])
  }

  @Test func `whether a conversation is long is settled when you open more of it`() throws {
    load(
      try TestDesk.card("a") { $0.thread = say(0...Talk.step) },
      try TestDesk.card("b") { $0.thread = say(0...Talk.step + 1) })
    #expect(!board.isLongTalk("b"))
    board.showEarlier(try held("a"))
    board.showEarlier(try held("b"))
    #expect(!board.isLongTalk("a"))
    #expect(board.isLongTalk("b"))
    // Built in another way, the text you read would jump.
    try change("a") { $0.thread += say(Talk.step + 1...Talk.step + 9) }
    #expect(try shown("a").count > Talk.step)
    #expect(!board.isLongTalk("a"))
    board.forget()
    #expect(!board.isLongTalk("b"))
  }

  // MARK: the list

  private var lists: [String: [String]] {
    Dictionary(uniqueKeysWithValues: board.sections.map { ($0.title, $0.items.map(\.id)) })
  }

  @Test func `the list has a section for each side, without empty ones or cards filtered out`()
    throws
  {
    load(
      try TestDesk.card("a") { $0.humanPriority = 1 },
      try TestDesk.card("b") { $0.humanPriority = 2 },
      try TestDesk.card("c") {
        $0.status = .needsAgent
        $0.humanPriority = 1
      })
    #expect(board.sections.map(\.title) == ["Needs you", "Claude is working"])
    #expect(lists == ["Needs you": ["a", "b"], "Claude is working": ["c"]])
    desk.filter = [2]
    #expect(lists == ["Needs you": ["b"]])
  }

  @Test func `a card you are writing on stays where it is until you leave it`() throws {
    load(try TestDesk.card("a"), try TestDesk.card("b"), try TestDesk.card("c"))
    board.enter("b")
    try change("b") { $0.status = .needsAgent }
    try change("a") { $0.status = .needsAgent }
    #expect(lists == ["Needs you": ["b", "c"], "Claude is working": ["a"]])
    #expect(board.isUnfolded(try held("b")))
    // The cursor of a card left behind doesn't let go of this one.
    board.leave("a")
    #expect(lists["Needs you"] == ["b", "c"])
    board.leave("b")
    #expect(lists == ["Needs you": ["c"], "Claude is working": ["a", "b"]])
    #expect(!board.isUnfolded(try held("b")))
  }

  @Test func `a card that is resolved while you write on it is let go`() throws {
    load(try TestDesk.card("a"), try TestDesk.card("b"))
    board.enter("a")
    board.write("Hel", on: try held("a"))
    try change("a") { $0.status = .resolved }
    #expect(board.sections.map(\.title) == ["Needs you", "Resolved"])
    #expect(!board.isUnfolded(try held("a")))
    // Its answer area goes only now.
    board.leave("a")
    #expect(!board.isUnfolded(try held("a")))
  }

  @Test func `writing holds a card too, as it may come before word of the cursor`() throws {
    load(try TestDesk.card("a"), try TestDesk.card(of: "single_choice", "b"))
    board.write("Hel", on: try held("a"))
    try change("a") { $0.status = .needsAgent }
    #expect(lists == ["Needs you": ["a", "b"]])
    board.writeOther("Cash", on: try held("b"))
    try change("b") { $0.status = .needsAgent }
    #expect(lists == ["Needs you": ["b"], "Claude is working": ["a"]])
  }

  @Test func `words written after the card moved keep it open when you leave`() throws {
    load(try TestDesk.card("a"))
    board.enter("a")
    try change("a") { $0.status = .needsAgent }
    board.write("Wait, also", on: try held("a"))
    board.leave("a")
    #expect(lists == ["Claude is working": ["a"]])
    #expect(board.isUnfolded(try held("a")))
  }

  @Test func `going to another card's field lets the first one go`() throws {
    load(try TestDesk.card("a"), try TestDesk.card("b"))
    board.enter("a")
    try change("a") { $0.status = .needsAgent }
    board.enter("b")
    board.leave("a")  // said late
    try change("b") { $0.status = .needsAgent }
    #expect(lists == ["Needs you": ["b"], "Claude is working": ["a"]])
  }

  @Test func `a card you sent moves on, unless you are writing more`() async throws {
    let card = try TestDesk.card("a")
    load(card)
    board.enter("a")
    test.hub.answer = { _ in
      var sent = card
      sent.version += 1
      sent.status = .needsAgent
      return #"{"item":\#(String(decoding: try JSONEncoder().encode(sent), as: UTF8.self))}"#
    }
    board.write("One", on: try held("a"))
    test.hub.whileAsked = { [board, desk] in
      if let item = desk.needs.first { board.write("One. Two", on: item) }
    }
    await board.send("a")
    #expect(lists == ["Needs you": ["a"]])
    test.hub.whileAsked = {}
    await board.send("a")
    #expect(lists == ["Claude is working": ["a"]])
  }

  @Test func `a card you are reading stays where it is until you are back at its top`() throws {
    load(try TestDesk.card("a"), try TestDesk.card("b") { $0.status = .needsAgent })
    board.fold("b")
    board.reads("b", true)
    try change("b") { $0.status = .needsHuman }
    #expect(lists == ["Needs you": ["a"], "Claude is working": ["b"]])
    // Writing on another one changes nothing about it, nor does writing on this one.
    board.enter("a")
    board.leave("a")
    board.enter("b")
    board.leave("b")
    #expect(lists == ["Needs you": ["a"], "Claude is working": ["b"]])
    board.reads("b", false)
    #expect(lists == ["Needs you": ["a", "b"]])
  }

  @Test func `back at its top a card moves on but stays open; out of sight it folds`() throws {
    load(try TestDesk.card("a"), try TestDesk.card("b"), try TestDesk.card("c"))
    for id in ["a", "b", "c"] { board.reads(id, true) }
    for id in ["a", "b"] { try change(id) { $0.status = .needsAgent } }
    board.reads("a", false)
    board.isGone("b")
    board.reads("c", false)
    #expect(lists == ["Needs you": ["c"], "Claude is working": ["a", "b"]])
    #expect(board.isUnfolded(try held("a")))
    #expect(!board.isUnfolded(try held("b")))
    // It waited for you anyway, so it folds as usual once Claude has it.
    try change("c") { $0.status = .needsAgent }
    #expect(!board.isUnfolded(try held("c")))
  }

  @Test func `one card you read and one you write on both stay`() throws {
    load(try TestDesk.card("a"), try TestDesk.card("b"), try TestDesk.card("c"))
    board.reads("a", true)
    board.enter("b")
    try change("a") { $0.status = .resolved }
    try change("b") { $0.status = .needsAgent }
    #expect(lists == ["Needs you": ["a", "b", "c"]])
    #expect(board.isUnfolded(try held("a")))
    board.leave("b")
    #expect(lists == ["Needs you": ["a", "c"], "Claude is working": ["b"]])
    board.fold("a")
    #expect(lists["Resolved"] == ["a"])
    #expect(!board.isUnfolded(try held("a")))
  }

  @Test func `a card you sent moves on, also when you read far down in it`() async throws {
    let card = try TestDesk.card("a")
    load(card)
    test.hub.answer = { _ in
      var sent = card
      sent.version += 1
      sent.status = .needsAgent
      return #"{"item":\#(String(decoding: try JSONEncoder().encode(sent), as: UTF8.self))}"#
    }
    board.reads("a", true)
    board.write("One", on: try held("a"))
    await board.send("a")
    #expect(lists == ["Claude is working": ["a"]])
    #expect(!board.isUnfolded(try held("a")))
    // Sent from there it stays there, and so does what you read.
    board.fold("a")
    board.reads("a", true)
    test.hub.answer = { _ in
      var sent = card
      sent.version += 2
      sent.status = .needsAgent
      return #"{"item":\#(String(decoding: try JSONEncoder().encode(sent), as: UTF8.self))}"#
    }
    board.write("Two", on: try held("a"))
    await board.send("a")
    try change("a") { $0.status = .needsHuman }
    #expect(lists == ["Claude is working": ["a"]])
  }

  // MARK: answering

  @Test func `writing in Other picks it, and clearing it doesn't pick it again`() throws {
    load(try TestDesk.card(of: "single_choice", "a"))
    board.pick("card", on: try held("a"))
    board.writeOther("Cash", on: try held("a"))
    #expect(desk[draft: "a"].picks == [Answer.other])
    #expect(desk[draft: "a"].other == "Cash")
    board.pick("card", on: try held("a"))
    // A field says once more what it holds: that is not typing.
    board.writeOther("Cash", on: try held("a"))
    #expect(desk[draft: "a"].picks == ["card"])
    board.writeOther("", on: try held("a"))
    #expect(desk[draft: "a"].picks == ["card"])
  }

  @Test func `writing in Other after Claude changed the options picks nothing by itself`() throws {
    load(
      try TestDesk.card(of: "single_choice", "a") {
        $0.kind = .multiChoice
        $0.allowOther = true
      })
    board.pick("card", on: try held("a"))
    board.pick("bank", on: try held("a"))
    try change("a") { $0.optionsVersion = ($0.optionsVersion ?? 0) + 1 }
    board.writeOther("C", on: try held("a"))
    let seen = Answer.current(desk[draft: "a"], for: try held("a"))
    #expect(seen.optionsChanged)
    #expect(seen.draft.picks.isEmpty)
    #expect(seen.draft.other == "C")
    #expect(!board.canSend(try held("a")))
    // A real press says that the new options were seen.
    board.pick(Answer.other, on: try held("a"))
    #expect(board.canSend(try held("a")))
    #expect(!Answer.current(desk[draft: "a"], for: try held("a")).optionsChanged)
  }

  @Test func `a pick takes away what it was picked against`() throws {
    load(try TestDesk.card(of: "suggestion", "a"))
    board.pick(.approve, on: try held("a"))
    #expect(desk[draft: "a"].verdict == .approve)
    board.pick(.approve, on: try held("a"))
    #expect(desk[draft: "a"].verdict == nil)
  }

  @Test func `send is offered only when there is something to send`() throws {
    load(
      try TestDesk.card("q"), try TestDesk.card(of: "single_choice", "c"),
      try TestDesk.card(of: "result", "r"), try TestDesk.card(of: "brief-open", "b"))
    #expect(
      try ["q", "c", "r", "b"].map { board.canSend(try held($0)) } == [false, false, true, false])
    board.write("  \n", on: try held("q"))
    #expect(!board.canSend(try held("q")))
    board.write("Yes", on: try held("q"))
    board.pick("bank", on: try held("c"))
    #expect(try ["q", "c"].map { board.canSend(try held($0)) } == [true, true])
  }

  @Test func `a result Claude is working on again isn't said OK to twice`() throws {
    load(try TestDesk.card(of: "result", "r") { $0.status = .needsAgent })
    #expect(!board.canSend(try held("r")))
    board.write("And the other one?", on: try held("r"))
    #expect(board.canSend(try held("r")))
  }

  @Test func `what can't be sent isn't, whoever asks`() async throws {
    load(try TestDesk.card(of: "result", "r") { $0.status = .needsAgent }, try TestDesk.card("q"))
    await board.send("r")
    await board.send("q")
    await board.send("nobody")
    #expect(test.hub.asked.isEmpty)
  }

  @Test func `a card only the cursor is in is not in use`() async throws {
    load(try TestDesk.card(of: "result", "r"))
    desk.onScreen = ["r"]
    board.enter("r")
    #expect(board.inUse == nil)
    await board.sendInUse()
    #expect(test.hub.asked.isEmpty)
    board.use("r")  // a click into its field
    await board.sendInUse()
    #expect(answers.map(\.verdict) == [.acknowledge])
  }

  @Test func `marks the card the keys would send, when several are open`() throws {
    load(try TestDesk.card("a"), try TestDesk.card("b"))
    for id in ["a", "b"] { board.fold(id) }
    #expect(board.marked == nil)
    board.use("a")
    #expect(board.marked == nil)  // there is nothing to send
    board.write("One", on: try held("a"))
    #expect(board.marked == "a")
    try change("b") { $0.status = .needsAgent }
    #expect(board.marked == nil)
    board.fold("b")
    #expect(board.marked == "a")
  }

  @Test func `the keys send the card in use, only while it is on screen`() async throws {
    load(try TestDesk.card("a"), try TestDesk.card("b"))
    await board.sendInUse()
    board.write("One", on: try held("a"))
    board.write("Two", on: try held("b"))
    #expect(board.inUse == "b")
    await board.sendInUse()
    #expect(answers.isEmpty)
    desk.onScreen = ["a", "b"]
    await board.sendInUse()
    #expect(answers.map(\.text) == ["Two"])
  }

  @Test func `the keys never say OK to a result nobody touched, nor close a card`() async throws {
    load(
      try TestDesk.card(of: "result", "r"),
      try TestDesk.card("p") {
        $0.resolution = Resolution(state: .proposed, by: .agent, summary: "Done")
      })
    desk.onScreen = ["r", "p"]
    await board.sendInUse()
    board.use("p")
    await board.sendInUse()
    #expect(test.hub.asked.isEmpty)
    board.write("Not yet", on: try held("p"))
    await board.sendInUse()
    #expect(answers.map(\.text) == ["Not yet"])
  }

  @Test func `after an answer has arrived no card is in use`() async throws {
    let card = try TestDesk.card("a")
    load(card)
    desk.onScreen = ["a"]
    board.write("One", on: try held("a"))
    await board.sendInUse()
    // It did not arrive, so the same keys try again.
    #expect(board.inUse == "a")
    test.hub.answer = { _ in
      var sent = card
      sent.version += 1
      sent.status = .needsAgent
      return #"{"item":\#(String(decoding: try JSONEncoder().encode(sent), as: UTF8.self))}"#
    }
    await board.sendInUse()
    #expect(board.inUse == nil)
    #expect(answers.count == 2)
  }

  // MARK: the web page

  @Test func `the web page opens only at an address on this Mac`() async throws {
    load(try TestDesk.card("a"))
    test.hub.answer = { _ in #"{"url":"http://127.0.0.1:4000/login?code=1"}"# }
    await board.openWebPage(from: "a")
    #expect(browser.opened.map(\.absoluteString) == ["http://127.0.0.1:4000/login?code=1"])
    #expect(board.webTrouble.isEmpty)
    test.hub.answer = { _ in #"{"url":"https://example.com/"}"# }
    await board.openWebPage(from: "a")
    #expect(browser.opened.count == 1)
    #expect(board.webTrouble["a"] != nil)
  }

  @Test func `says why the web page did not open, until it does`() async throws {
    load(try TestDesk.card("a"))
    await board.openWebPage(from: "a")
    #expect(board.webTrouble["a"] == "asyncPrompts can't be reached. Try again.")
    test.hub.answer = { _ in #"{"url":"http://localhost:4000/"}"# }
    browser.works = false
    await board.openWebPage(from: "a")
    #expect(board.webTrouble["a"] == "Your browser could not be opened.")
    browser.works = true
    await board.openWebPage(from: "a")
    #expect(board.webTrouble.isEmpty)
  }

  // MARK: the headline

  private func headline(_ hub: TabStatus.Hub = .live, isLoaded: Bool = true) -> Headline {
    Headline(desk, hub: hub, isLoaded: isLoaded)
  }
  private func projects(needs: Int, _ change: (inout ProjectSummary) -> Void = { _ in }) {
    desk.apply(.projects([TestDesk.summary(TestDesk.project, needs: needs, change)]))
  }

  @Test(arguments: [
    (0, "Nothing needs you"), (1, "One thing needs you"), (2, "Two things need you"),
    (7, "Seven things need you"), (8, "8 things need you"),
  ])
  func `says how many cards wait in this project`(needs: Int, title: String) throws {
    projects(needs: needs)
    load(try TestDesk.card("a"))
    #expect(headline() == Headline(title: title))
  }

  @Test func `says why there are no cards`() throws {
    #expect(headline().instead == "Claude's cards will show up here.")
    projects(needs: 0)
    #expect(headline(isLoaded: false).instead == "Loading the cards…")
    #expect(headline().instead == "No cards here yet.")
    projects(needs: 0) { $0.unreadable = true }
    #expect(headline().instead == "The saved cards of this project can't be read.")
    load(try TestDesk.card("a") { $0.humanPriority = 1 })
    projects(needs: 1)
    #expect(headline().instead == nil)
    desk.filter = [2]
    #expect(headline().instead == "No cards with this priority.")
  }

  @Test func `says how many cards can't be shown, never that there are none`() throws {
    projects(needs: 1)
    let project = TestDesk.project
    desk.apply(.cards(project: project, ids: ["a", "b", "c", "words"]))
    // Written in the web page's prompt bar: no card, and nothing is wrong with it.
    desk.apply(.card(project: project, try TestDesk.card("words") { $0.kind = .prompt }))
    #expect(desk.notShown.isEmpty, "They may still come.")
    desk.apply(.cardUnreadable(project: project, id: "a"))
    desk.apply(.card(project: project, try TestDesk.card("c")))
    desk.apply(.ready(project: project))
    #expect(desk.notShown == ["a", "b"])
    #expect(headline().note == "2 cards can't be shown here. They are on the web page.")
    #expect(headline().instead == nil)
    #expect(headline().pointsToPage)
    // Without any other card it stands in their place.
    desk.apply(.cards(project: project, ids: ["a"]))
    desk.apply(.ready(project: project))
    #expect(headline().title == "One thing needs you")
    #expect(headline().note == nil)
    #expect(headline().instead == "1 card can't be shown here. It is on the web page.")
    #expect(headline().pointsToPage)
    // It comes after all, or is gone.
    desk.apply(.card(project: project, try TestDesk.card("a")))
    #expect(desk.notShown.isEmpty)
    #expect(!headline().pointsToPage)
    desk.apply(.cardUnreadable(project: project, id: "new"))
    #expect(desk.notShown == ["new"])
    desk.apply(.cardUnreadable(project: project, id: "a"))
    #expect(desk.notShown == ["new", "a"], "What it asked before may have changed.")
    #expect(desk.needs.isEmpty)
    desk.apply(.card(project: project, try TestDesk.card("a")))
    #expect(desk.needs.map(\.id) == ["a"])
    desk.apply(.cards(project: project, ids: ["a"]))
    #expect(desk.notShown.isEmpty)
  }

  @Test func `without a hub it says so, and keeps showing the cards it has`() throws {
    projects(needs: 1)
    #expect(
      headline(.asleep)
        == Headline(
          title: "asyncPrompts is not running", instead: "Starts with your next Claude Code session"
        ))
    #expect(headline(.appTooOld).title == "asyncPrompts needs an update")
    load(try TestDesk.card("a"))
    #expect(
      headline(.asleep)
        == Headline(
          title: "One thing needs you",
          note: "asyncPrompts is not running. What you write is kept."))
  }

  @Test func `a link that the browser doesn't open says so on its card`() throws {
    let link = try #require(URL(string: "https://example.com/a"))
    browser.works = false
    board.openLink(link, from: "a")
    #expect(board.webTrouble == ["a": "Your browser could not be opened."])
    browser.works = true
    board.openLink(link, from: "a")
    #expect(board.webTrouble.isEmpty)
  }

  @Test func `a link in a card goes to the browser only if it is a plain web address`() throws {
    for link in ["https://example.com/a", "file:///bin/ls", "x-app:go", "https://a.com@b.com/"] {
      board.openLink(try #require(URL(string: link)), from: "a")
    }
    #expect(browser.opened.map(\.absoluteString) == ["https://example.com/a"])
  }
}
