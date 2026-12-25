import Foundation
import Testing

@testable import DeskCore

/// Keeps what the window would have to show.
@MainActor private final class TestStage: Stage {
  private(set) var said: [String] = []
  var moves: [StackMove] = []
  func willSend(_ item: Item) { said.append("sends " + item.id) }
  func stays(_ id: String) { said.append(id + " stays") }
  func cleared() { said.append("cleared") }
  func moved(_ move: StackMove) {
    moves.append(move)
    let order = move.after.map(\.item.id).joined()
    switch move.cause {
    case .flip(let next): said.append((next ? "next " : "last ") + order)
    case .bring: said.append("brought " + order)
    case .sent(let id, let status): said.append("\(id) \(status) \(order)")
    case .putAside(let id): said.append("\(id) aside \(order)")
    case .event: said.append("event " + order)
    case .left: said.append("left " + order)
    }
  }
}

@MainActor @Suite(.timeLimit(.minutes(1))) struct BoardStackTests {
  private let test: TestDesk
  private var desk: Desk { test.desk }
  private let board: Board
  private let stage = TestStage()

  init() throws {
    test = try TestDesk()
    board = Board(test.desk, hub: test.hub) { _ in true }
    board.stage = stage
    desk.current = TestDesk.project
  }

  // MARK: helpers

  private func load(_ items: [Item], in project: String = TestDesk.project) {
    for event in TestDesk.events(items, in: project) { board.apply(event) }
  }
  private func load(_ letters: String, in project: String = TestDesk.project) throws {
    load(try letters.map { try TestDesk.fresh("\($0)") }, in: project)
  }
  private var order: String { board.slots.map(\.item.id).joined() }
  private func held(_ id: String) throws -> Item {
    try #require((desk.needs + desk.working + desk.resolved).first { $0.id == id })
  }
  private func changed(_ id: String, _ change: (inout Item) -> Void) throws -> Item {
    var item = try held(id)
    item.version += 1
    change(&item)
    return item
  }
  private func change(_ id: String, _ change: (inout Item) -> Void) throws {
    board.apply(.card(project: TestDesk.project, try changed(id, change)))
  }
  private func reply(_ item: Item) throws -> String {
    #"{"item":\#(String(decoding: try JSONEncoder().encode(item), as: UTF8.self))}"#
  }
  /// The hub takes the next answer on this card.
  private func takeAnswer(on id: String, as status: Item.Status = .needsAgent) throws {
    let reply = try reply(try changed(id) { $0.status = status })
    test.hub.answer = { _ in reply }
  }
  private var answers: [String?] {
    test.hub.asked.compactMap { if case .reply(_, let input) = $0 { input.text } else { nil } }
  }

  // MARK: reading

  /// The front card's text is scrolled when Claude goes on working on it.
  private func readOnWhileClaudeWorks() throws {
    try load("abc")
    board.reads("a", true)
    try change("a") { $0.status = .needsAgent }
  }

  @Test func `the card you are reading stays in front, whatever the hub says`() throws {
    try readOnWhileClaudeWorks()
    #expect(order == "abc")
    try change("b") { $0.pinned = true }
    #expect(order == "abc")
    #expect(!board.isWriting)
  }

  @Test func `back at the top of its text it still doesn't leave under your eyes`() throws {
    try readOnWhileClaudeWorks()
    board.reads("a", false)
    try change("c") { $0.title = "Another title" }
    #expect(order == "abc")
    board.flip(next: true)
    #expect(order == "bc")
  }

  @Test func `a card you have read leaves with its answer`() async throws {
    try load("abc")
    board.reads("a", true)
    let item = try held("a")
    board.write("yes", on: item)
    board.leave("a")
    try takeAnswer(on: "a")
    await board.send("a")
    #expect(order == "bc")
  }

  @Test(arguments: ["the list", "folding", "the text goes"])
  func `a card you were reading leaves the stack with`(_ way: String) throws {
    try readOnWhileClaudeWorks()
    switch way {
    case "the list":
      board.show(.all)
      board.show(.stack)
    case "folding": board.fold("a")
    default: board.isGone("a")
    }
    #expect(order == "bc")
  }

  @Test func `a card closed while you read it makes room in the stack`() throws {
    try load("abc")
    board.reads("a", true)
    try change("a") { $0.status = .resolved }
    #expect(order == "bc")
  }

  // MARK: the big card

  @Test func `one card grows, and is small again`() throws {
    try load("ab")
    #expect(board.big == nil)
    board.grow("a")
    #expect(board.big?.id == "a")
    board.shrink()
    #expect(board.big == nil)
  }

  @Test func `only a card you see can grow`() throws {
    try load("ab")
    board.grow("b")
    #expect(board.big == nil)
    board.grow("none")
    #expect(board.big == nil)
    board.show(.all)
    board.grow("b")
    #expect(board.big?.id == "b")
  }

  @Test func `a card of the list that grows lies open when it is small again`() throws {
    try load("ab")
    board.show(.all)
    board.grow("b")
    board.shrink()
    #expect(board.isUnfolded(try held("b")))
    board.grow("b")  // It stays open.
    board.shrink()
    #expect(board.isUnfolded(try held("b")))
    // In the stack nothing is folded, so nothing is opened for the list either.
    board.show(.stack)
    board.grow("a")
    #expect(!board.isUnfolded(try held("a")))
  }

  @Test func `Later shows the next card just as big, and nothing flips behind it`() throws {
    try load("ab")
    board.grow("a")
    board.flip(next: true)
    #expect(board.big?.id == "b")
    #expect(stage.moves.last?.wasBig == true)
    board.shrink()
    board.flip(next: true)
    #expect(board.big == nil)
    #expect(stage.moves.last?.wasBig == false)
  }

  @Test(arguments: [Arrangement.stack, .all])
  func `a big card is small again once its answer is with Claude`(_ cards: Arrangement) async throws {
    try load("ab")
    board.show(cards)
    desk.onScreen = ["a"]
    board.grow("a")
    board.write("yes", on: try held("a"))
    try takeAnswer(on: "a")
    await board.sendInUse()
    #expect(answers == ["yes"])
    #expect(board.big == nil)
    #expect(stage.moves.last?.wasBig == true)
  }

  @Test func `a big card stays big when its answer did not arrive`() async throws {
    try load("ab")
    board.grow("a")
    board.write("yes", on: try held("a"))
    test.hub.answer = { _ in throw HubError.unreadable }
    await board.send("a")
    #expect(board.big?.id == "a")
  }

  @Test func `a big card that is no longer there does not come back big`() throws {
    try load("ab")
    let old = try held("a")
    board.grow("a")
    try change("a") { $0.status = .resolved }
    #expect(board.big == nil)
    board.apply(.card(project: TestDesk.project, try changed("a") { $0.status = old.status }))
    board.bring("a")
    #expect(board.big == nil)
  }

  @Test(arguments: ["the list", "another project"])
  func `nothing is big after`(_ way: String) throws {
    try load("ab")
    board.grow("a")
    if way == "the list" { board.show(.all) } else { board.forget() }
    #expect(board.big == nil)
    board.show(.stack)
    #expect(board.big == nil)
  }

  @Test func `a card you were reading stays when it grows`() throws {
    try readOnWhileClaudeWorks()
    board.grow("a")
    board.isGone("a")  // the small one's text
    #expect(board.big?.id == "a")
    board.shrink()
    board.isGone("a")
    #expect(order == "bc")
  }

  @Test func `keys answer the big card, also over a list`() async throws {
    let options = ["x", "y"].map { Option(id: $0, label: $0) }
    load(try ["a", "b"].map { id in
      try TestDesk.fresh(id) { ($0.kind, $0.options) = (.singleChoice, options) }
    })
    board.show(.all)
    desk.onScreen = ["a", "b"]
    board.pick("x", on: try held("a"))
    #expect(board.pick(number: 2) == nil)
    board.grow("b")
    await board.sendInUse()  // a was in use, but b is what you see
    #expect(test.hub.asked.allSatisfy { if case .reply = $0 { false } else { true } })
    #expect(board.pick(number: 2) == "y")
    #expect(desk[draft: "b"].picks == ["y"])
    #expect(desk[draft: "a"].picks == ["x"])
    #expect(board.marked == nil)
  }

  // MARK: the order

  @Test func `the cards show once all have come, pinned ones first`() throws {
    for event in TestDesk.events(
      [try TestDesk.fresh("a"), try TestDesk.fresh("b") { $0.pinned = true }])
    {
      #expect(board.slots.isEmpty)
      board.apply(event)
    }
    #expect(order == "ba")
  }

  @Test func `the hub's cards coming afresh keep your order`() throws {
    try load("abc")
    board.flip(next: true)
    board.apply(.cards(project: TestDesk.project, ids: ["a", "b", "c", "d"]))
    #expect(order == "bca")
    for id in ["a", "c", "b", "d"] {
      board.apply(.card(project: TestDesk.project, try TestDesk.fresh(id)))
    }
    board.apply(.ready(project: TestDesk.project))
    #expect(order == "bcad")
  }

  @Test func `each project keeps its order while another one is shown`() throws {
    try load("abc")
    board.flip(next: true)
    board.forget()
    desk.current = "other"
    #expect(board.slots.isEmpty)
    try load("xy", in: "other")
    #expect(order == "xy")
    board.forget()
    desk.current = TestDesk.project
    #expect(board.slots.isEmpty)
    try load("abc")
    #expect(order == "bca")
  }

  @Test func `the front card leaves while open: an unsent draft stays with its own card`() throws {
    try load("abc")
    board.write("For a", on: try held("a"))
    board.leave("a")
    try change("a") { $0.status = .needsAgent }
    #expect(order == "bc")
    #expect(desk[draft: "a"].text == "For a")
    #expect(desk[draft: "b"].isEmpty)
    #expect(board.isUnfolded(try held("a")))
  }

  @Test func `a card stays in the stack when Claude changes its priority under a filter`() throws {
    load([try TestDesk.fresh("a") { $0.humanPriority = 1 }, try TestDesk.fresh("b")])
    desk.filter = [1]
    #expect(order == "a")
    try change("a") { $0.humanPriority = 3 }
    #expect(order == "a")
  }

  @Test func `says how many cards are behind, also when they can't all be seen`() throws {
    #expect(board.behind == 0)
    try load("abcdefghij")
    #expect(board.slots.count == 4)
    #expect(board.behind == 9)
    desk.filter = [1]
    #expect(board.behind == 0)
  }

  // MARK: writing

  @Test func `the card you are writing on stays in front, whatever the hub says`() throws {
    try load("abc")
    board.enter("a")
    board.write("Wait", on: try held("a"))
    try change("a") { $0.status = .needsAgent }
    try change("b") { $0.status = .needsAgent }
    board.apply(.card(project: TestDesk.project, try TestDesk.fresh("d")))
    board.apply(.card(project: TestDesk.project, try TestDesk.card("e")))  // a reply
    #expect(order == "aecd")
    board.leave("a")
    #expect(order == "ecd")
    #expect(desk[draft: "a"].text == "Wait")
  }

  @Test(arguments: [(true, "bc"), (false, "cb")])
  func `turning away from a card that waits no more lets it go, and skips no other`(
    next: Bool, left: String
  ) throws {
    try load("abc")
    board.enter("a")
    try change("a") { $0.status = .needsAgent }
    board.flip(next: next)
    #expect(order == left)
  }

  @Test func `a card closed while you write makes room, and takes no key meant for the one before`()
    throws
  {
    try load("ab")
    board.enter("a")
    board.write("Give the", on: try held("a"))
    try change("a") { $0.status = .resolved }
    #expect(order == "b")
    let now = ContinuousClock.now
    #expect(!board.accepts(.other, at: now))
    #expect(!board.accepts(.flip, at: now + .milliseconds(300)))
    #expect(board.accepts(.answer, at: now + .seconds(1)))
  }

  @Test(arguments: ["its rest", "other options"])
  func `letters for a closed card count for none while the next one gets`(_ what: String) throws {
    try load("ab")
    if what == "its rest" { try change("b") { $0.isBrief = true } }
    board.enter("a")
    board.write("Give the", on: try held("a"))
    try change("a") { $0.status = .resolved }
    var now = ContinuousClock.now
    #expect(!board.accepts(.other, at: now))
    try change("b") {
      $0.isBrief = false
      $0.options = [Option(id: "new", label: "New")]
    }
    // You go on writing, without a pause.
    for _ in 1...6 {
      now += .milliseconds(200)
      #expect(!board.accepts(.answer, at: now))
      #expect(!board.accepts(.flip, at: now))
    }
    #expect(board.accepts(.answer, at: now + .seconds(1)))
  }

  @Test func `a card that comes by itself is not answered by keys at once`() throws {
    try load("abc")
    try change("a") { $0.status = .needsAgent }
    #expect(!board.accepts(.answer))
    #expect(board.accepts(.flip))
    #expect(board.accepts(.answer, at: .now + .seconds(1)))
    // One behind is no reason to wait, nor is one you turned to.
    try change("c") { $0.status = .needsAgent }
    #expect(board.accepts(.answer))
    board.flip(next: true)
    #expect(board.accepts(.answer))
  }

  // MARK: picking and sending

  @Test func `a digit picks the front card's option with that number`() throws {
    load([
      try TestDesk.card(of: "single_choice", "a"), try TestDesk.card(of: "suggestion", "b"),
      try TestDesk.fresh("c"),
    ])
    let options = try #require(try held("a").options).map(\.id)
    #expect(board.pick(number: 2) == options[1])
    #expect(desk[draft: "a"].picks == [options[1]])
    #expect(board.pick(number: options.count + 1) == nil)
    #expect(board.pick(number: 0) == nil)
    #expect(desk[draft: "a"].picks == [options[1]])
    board.flip(next: true)
    board.pick(number: 2)
    #expect(desk[draft: "b"].verdict == .reject)
    board.flip(next: true)
    board.pick(number: 1)
    #expect(desk[draft: "c"].isEmpty)
  }

  @Test func `a digit picks nothing while Claude asks whether to close, or in the list`() throws {
    load([
      try TestDesk.card(of: "single_choice", "a") {
        $0.resolution = Resolution(state: .proposed, by: .agent, summary: "Done")
      }, try TestDesk.card(of: "single_choice", "b"),
    ])
    board.pick(number: 1)
    board.flip(next: true)
    board.show(.all)
    board.pick(number: 1)
    #expect(desk.drafts[TestDesk.project, "a"].isEmpty)
    #expect(desk.drafts[TestDesk.project, "b"].isEmpty)
  }

  @Test func `an answered card shows its options only when you want to change the answer`()
    async throws
  {
    let answered = try TestDesk.card(of: "single_choice", "a") {
      let pick = Message(
        id: "m9", seq: 9, author: .human, event: .reply, at: 9,
        choices: [ChoiceRef(id: "bank", label: "Bank transfer")])
      $0.thread.append(pick)
    }
    load([answered, try TestDesk.card(of: "single_choice", "b")])
    #expect(board.showsOptions(try held("b")))
    #expect(!board.showsOptions(try held("a")))
    // You can't see what the digit would pick.
    #expect(board.pick(number: 1) == nil)
    #expect(desk[draft: "a"].isEmpty)
    board.changeAnswer("a")
    #expect(board.showsOptions(try held("a")))
    let option = board.pick(number: 1)
    #expect(option == "card")
    board.pick(number: 1)  // Taken back: the options stay.
    #expect(board.showsOptions(try held("a")))
    board.pick(number: 1)
    try takeAnswer(on: "a")
    await board.send("a")
    #expect(!board.showsOptions(answered))
  }

  @Test func `a pick that is not sent yet is never hidden`() throws {
    load([
      try TestDesk.card(of: "single_choice", "a") {
        $0.thread.append(
          Message(id: "m9", seq: 9, author: .human, event: .reply, at: 9, other: "Cash"))
      }
    ])
    #expect(!board.showsOptions(try held("a")))
    board.writeOther("Gold", on: try held("a"))
    #expect(board.showsOptions(try held("a")))
  }

  @Test func `Command+Return sends the front card, once you chose something on it`() async throws {
    try load("ab")
    desk.onScreen = ["a", "b"]
    board.write("One", on: try held("a"))
    board.flip(next: true)
    await board.sendInUse()  // b is in front, and untouched
    #expect(answers.isEmpty)
    board.write("Two", on: try held("b"))
    board.flip(next: false)
    await board.sendInUse()
    #expect(answers == ["One"])
    desk.onScreen = []
    board.flip(next: true)
    await board.sendInUse()
    #expect(answers == ["One"])
  }

  @Test func `what was chosen before the cards were let go has to be touched again`() async throws {
    try load("a")
    desk.onScreen = ["a"]
    board.write("One", on: try held("a"))
    board.forget()
    try load("a")
    await board.sendInUse()
    #expect(answers.isEmpty)
  }

  @Test func `a card that comes back after your answer has to be touched again`() async throws {
    load([try TestDesk.fresh("a") { $0.kind = .result }])
    desk.onScreen = ["a"]
    board.use("a")
    try takeAnswer(on: "a")
    await board.sendInUse()
    #expect(answers.count == 1)
    try change("a") { $0.status = .needsHuman }
    #expect(order == "a")
    await board.sendInUse()
    #expect(answers.count == 1)
  }

  // MARK: what the window shows

  @Test func `each turn is shown, with the cards before and after`() throws {
    try load("abc")
    stage.moves = []
    board.flip(next: true)
    board.flip(next: false)
    board.bring("c")
    #expect(stage.said.suffix(3) == ["next bca", "last abc", "brought cab"])
    #expect(stage.moves.first?.before.map(\.item.id) == ["a", "b", "c"])
  }

  @Test func `a card that comes or goes is shown, one that only changes is not`() throws {
    try load("ab")
    let before = stage.said.count
    try change("a") { $0.title = "Another" }
    #expect(stage.said.count == before)
    board.apply(.card(project: TestDesk.project, try TestDesk.fresh("c")))
    try change("a") { $0.status = .needsAgent }
    #expect(stage.said.suffix(2) == ["event abc", "event bc"])
  }

  @Test func `an answer is shown going to Claude only once the hub has taken it`() async throws {
    try load("ab")
    try takeAnswer(on: "a")
    test.hub.whileAsked = { [stage, board] in
      #expect(stage.said.last == "sends a")
      #expect(board.slots.map(\.item.id) == ["a", "b"])
    }
    board.write("Yes", on: try held("a"))
    #expect(board.accepts(.answer, at: .now + .seconds(1)))  // past the one for loading
    await board.send("a")
    #expect(stage.said.last == "a needsAgent b")
    #expect(!board.accepts(.answer))
  }

  @Test func `a closed card is shown going to the closed ones`() async throws {
    load([
      try TestDesk.fresh("a") {
        $0.resolution = Resolution(state: .proposed, by: .agent, summary: "Done")
      }, try TestDesk.fresh("b"),
    ])
    try takeAnswer(on: "a", as: .resolved)
    await board.agree("a")
    #expect(stage.said.last == "a resolved b")
  }

  @Test(arguments: [true, false])
  func `a refused answer leaves the card where it is, with its error`(hasCursor: Bool) async throws
  {
    try load("ab")
    board.write("Yes", on: try held("a"))
    if !hasCursor { board.leave("a") }
    await board.send("a")
    #expect(stage.said.suffix(2) == ["sends a", "a stays"])
    #expect(order == "ab")
    #expect(desk.errors["a"] != nil)
    #expect(desk[draft: "a"].text == "Yes")
  }

  @Test func `word of the change may come before the hub's reply: it is shown once`() async throws {
    try load("ab")
    try takeAnswer(on: "a")
    let sent = try changed("a") { $0.status = .needsAgent }
    test.hub.whileAsked = { [board] in
      board.apply(.card(project: TestDesk.project, sent))
      #expect(board.slots.map(\.item.id) == ["a", "b"])
    }
    board.write("Yes", on: try held("a"))
    let before = stage.said.count
    await board.send("a")
    #expect(stage.said.dropFirst(before) == ["sends a", "a needsAgent b"])
  }

  // MARK: what flies, and what goes on playing

  /// Sends the first card; `meanwhile` happens before the hub's answer.
  private func flies(_ arrangement: Arrangement = .stack, meanwhile: @escaping () -> Void)
    async throws -> Bool?
  {
    try load("abc")
    board.show(arrangement)
    desk.onScreen = ["a", "b", "c"]
    try takeAnswer(on: "a")
    board.write("Yes", on: try held("a"))
    board.leave("a")
    test.hub.whileAsked = meanwhile
    await board.send("a")
    guard case .sent("a", .needsAgent) = stage.moves.last?.cause else { return nil }
    return stage.moves.last?.flies
  }

  @Test func `a sent card flies when it is still in front`() async throws {
    let flies = try await flies {}
    #expect(flies == true)
  }

  @Test func `a sent card you turned away from does not fly over the one you write on`()
    async throws
  {
    let next = try TestDesk.fresh("b")
    let flies = try await flies { [board] in
      board.flip(next: true)
      board.write("Half a tho", on: next)
    }
    #expect(flies == false)
    #expect(order == "bc")
    #expect(desk[draft: "b"].text == "Half a tho")
  }

  @Test func `a sent card you turned away from does not fly at all`() async throws {
    let flies = try await flies { [board] in board.flip(next: true) }
    #expect(flies == false)
  }

  @Test func `in the list a sent card flies, unless you write on another or don't see it`()
    async throws
  {
    let alone = try await flies(.all) {}
    #expect(alone == true)
    let next = try TestDesk.fresh("b")
    let whileWriting = try await flies(.all) { [board] in board.write("Half a tho", on: next) }
    #expect(whileWriting == false)
    board.leave("b")
    let outOfSight = try await flies(.all) { [desk] in desk.onScreen = ["b", "c"] }
    #expect(outOfSight == false)
  }

  /// Whether this turn plays on after what happened last.
  private func goesOn(_ turn: StackMove) throws -> Bool {
    try #require(stage.moves.last).leavesAlone(turn)
  }

  @Test func `a turn goes on while a change leaves its cards where they go`() throws {
    load(try "abc".map { try TestDesk.fresh("\($0)") { $0.humanPriority = 1 } })
    board.flip(next: true)
    let turn = try #require(stage.moves.last)
    board.apply(.card(project: TestDesk.project, try TestDesk.fresh("z")))  // comes last
    #expect(try goesOn(turn))
    // A reply lies right behind the front card and pushes the others up.
    board.apply(
      .card(project: TestDesk.project, try TestDesk.card("r") { $0.humanPriority = 1 }))
    #expect(order == "brcaz")
    #expect(try !goesOn(turn))
  }

  @Test func `a turn ends when a card it moves goes, or when you turn again`() throws {
    try load("abc")
    board.flip(next: true)
    let turn = try #require(stage.moves.last)
    try change("c") { $0.status = .needsAgent }
    #expect(try !goesOn(turn))
    board.flip(next: true)
    #expect(try !goesOn(turn))
    let second = try #require(stage.moves.last)
    board.flip(next: true)
    board.flip(next: true)  // the same cards in the same places, but you turned
    #expect(try !goesOn(second))
  }

  @Test func `a card whose rest has just come takes no key at once`() throws {
    let brief = try TestDesk.fresh("a") { $0.isBrief = true }
    load([brief, try TestDesk.fresh("b")])
    board.flip(next: true)
    board.flip(next: false)
    #expect(board.accepts(.answer))
    try change("a") { $0.isBrief = false }
    #expect(!board.accepts(.answer))
    #expect(board.accepts(.answer, at: .now + PressRule.pause))
  }

  @Test func `a number key waits too when the options are other ones now`() throws {
    let options = [Option(id: "one", label: "One"), Option(id: "two", label: "Two")]
    load([try TestDesk.fresh("a") { $0.options = options }])
    #expect(board.accepts(.answer, at: .now + PressRule.pause))  // it has just opened
    #expect(board.accepts(.answer))
    try change("a") { $0.options = options.reversed() }
    #expect(!board.accepts(.answer))
  }

  @Test func `Command+Return waits, like the button, when Claude has just rewritten the card`()
    throws
  {
    try load("ab")
    #expect(board.accepts(.answer, at: .now + PressRule.pause))  // it has just opened
    try change("b") { $0.title = "Another question" }
    #expect(board.accepts(.answer))
    try change("a") { $0.title = "Another question" }
    #expect(!board.accepts(.answer))
    #expect(board.accepts(.answer, at: .now + PressRule.pause))
  }

  @Test func `there is something to turn to only while another card waits in the stack`() throws {
    load([try TestDesk.fresh("a") { $0.humanPriority = 1 }])
    #expect(!board.canTurn)
    board.apply(.card(project: TestDesk.project, try TestDesk.fresh("b")))
    #expect(board.canTurn)
    desk.filter = [1]  // hides the other one
    #expect(!board.canTurn)
    desk.filter = []
    board.show(.all)
    #expect(!board.canTurn)
  }

  @Test func `a card you write on while it is sent stays, with the new words`() async throws {
    try load("ab")
    try takeAnswer(on: "a")
    test.hub.whileAsked = { [board, desk] in
      if let item = desk.needs.first { board.write("Yes. And", on: item) }
    }
    board.enter("a")
    board.write("Yes", on: try held("a"))
    await board.send("a")
    #expect(order == "ab")
    #expect(desk[draft: "a"].text == "Yes. And")
    #expect(stage.said.last == "a stays")
  }

  @Test func `another project shown while a card is on its way: nothing is shown there`()
    async throws
  {
    try load("ab")
    try takeAnswer(on: "a")
    test.hub.whileAsked = { [board, desk] in
      board.forget()
      desk.current = "other"
      for event in TestDesk.events([], in: "other") { board.apply(event) }
    }
    board.write("Yes", on: try held("a"))
    await board.send("a")
    #expect(stage.said.suffix(2) == ["sends a", "cleared"])
    #expect(board.leaving.isEmpty)
  }

  @Test func `in the list nothing turns, but a sent card is shown going`() async throws {
    board.show(.all)
    try load("ab")
    let before = stage.said.count
    board.flip(next: true)
    try change("b") { $0.status = .needsAgent }
    #expect(stage.said.count == before)
    try takeAnswer(on: "a")
    board.write("Yes", on: try held("a"))
    await board.send("a")
    #expect(stage.said.last?.hasPrefix("a needsAgent") == true)
  }

  @Test func `a note on a card Claude works on already flies nowhere`() async throws {
    board.show(.all)
    try load("ab")
    try change("a") { $0.status = .needsAgent }
    board.fold("a")
    desk.onScreen = ["a"]
    try takeAnswer(on: "a")
    board.write("One more thing", on: try held("a"))
    await board.send("a")
    #expect(answers == ["One more thing"])
    #expect(stage.moves.last?.flies == false)
  }

  // MARK: the lists behind the icons

  @Test func `an icon lists its own cards, and a second press leads back`() throws {
    var remembered: [Arrangement] = []
    board.onArrange = { remembered.append($0) }
    try load("abc")
    try change("b") { $0.status = .needsAgent }
    try change("c") { $0.status = .resolved }
    func titles() -> [String] { board.sections.map(\.title) }
    board.show(.all)
    #expect(titles() == ["Needs you", "Claude is working", "Resolved"])
    board.toggle(.working)
    #expect(titles() == ["Claude is working"])
    board.toggle(.resolved)
    #expect(titles() == ["Resolved"])
    board.toggle(.resolved)
    #expect(board.arrangement == .all)
    // Only these two are what you choose to see when the window opens.
    #expect(remembered == [.all, .all])
  }

  @Test func `a card you read in the list behind an icon stays when Claude answers`() throws {
    try load("a")
    try change("a") { $0.status = .needsAgent }
    board.toggle(.working)
    func shown() -> [String] { board.sections.flatMap(\.items).map(\.id) }
    board.reads("a", true)
    try change("a") { $0.status = .needsHuman }
    #expect(shown() == ["a"])
    board.reads("a", false)  // back at its top: it would vanish while you look at it
    #expect(shown() == ["a"])
    board.isGone("a")
    #expect(shown() == [])
  }

  @Test func `a card you write on stays in the list behind an icon, whatever the hub says`() throws
  {
    try load("ab")
    for id in ["a", "b"] { try change(id) { $0.status = .needsAgent } }
    board.toggle(.working)
    board.write("Half a tho", on: try held("b"))
    try change("b") { $0.status = .needsHuman }
    #expect(board.sections.flatMap(\.items).map(\.id) == ["a", "b"])
    board.leave("b")
    #expect(board.sections.flatMap(\.items).map(\.id) == ["a"])
  }

  // MARK: the headline

  @Test func `the lists behind the icons say what they are, and when they are empty`() throws {
    desk.apply(.projects([TestDesk.summary(TestDesk.project, needs: 1)]))
    try load("ab")
    func headline(_ list: Arrangement, isLoaded: Bool = true) -> Headline {
      board.show(list)
      return Headline(
        desk, hub: .live, isLoaded: isLoaded, in: list, isEmpty: board.sections.isEmpty)
    }
    #expect(headline(.working, isLoaded: false).instead == "Loading the cards…")
    func headlineNow() -> String? {
      Headline(
        desk, hub: .live, isLoaded: true, in: board.arrangement, isEmpty: board.sections.isEmpty
      ).instead
    }
    #expect(
      headline(.working) == Headline(title: "Claude is working", instead: "Nothing here right now.")
    )
    #expect(headline(.resolved) == Headline(title: "Resolved", instead: "Nothing here right now."))
    try change("b") { $0.status = .needsAgent }
    #expect(headline(.working) == Headline(title: "Claude is working"))
    desk.filter = [1]
    #expect(headline(.working).instead == "No cards with this priority.")
    // One you write on is still shown, though it waits for you again.
    desk.filter = []
    #expect(headline(.working).instead == nil)
    board.write("Half a tho", on: try held("b"))
    try change("b") { $0.status = .needsHuman }
    #expect(headlineNow() == nil)
  }

  @Test func `says why the stack is empty`() throws {
    func words(isLoaded: Bool = true) -> String? {
      Headline(
        desk, hub: .live, isLoaded: isLoaded, in: .stack, isEmpty: board.slots.isEmpty
      ).instead
    }
    desk.apply(.projects([TestDesk.summary(TestDesk.project, needs: 1)]))
    board.apply(.cards(project: TestDesk.project, ids: ["a", "b"]))
    board.apply(.card(project: TestDesk.project, try TestDesk.fresh("a")))
    #expect(words(isLoaded: false) == "Loading the cards…")
    try load("ab")
    #expect(words() == nil)
    desk.filter = [1]
    #expect(words() == "No cards with this priority.")
    desk.filter = []
    for id in ["a", "b"] { try change(id) { $0.status = .needsAgent } }
    #expect(words() == "You are all caught up.")
    board.apply(.cardUnreadable(project: TestDesk.project, id: "c"))
    #expect(words() == "1 card can't be shown here. It is on the web page.")
    // It doesn't wait for you.
    desk.apply(.projects([TestDesk.summary(TestDesk.project, needs: 0)]))
    #expect(words() == "You are all caught up.")
    // A card you write on is still there.
    try load("ab")
    for id in ["a", "b"] { try change(id) { $0.status = .needsHuman } }
    board.enter("a")
    for id in ["a", "b"] { try change(id) { $0.status = .needsAgent } }
    #expect(words() == nil)
  }

  // MARK: a card that a message links to

  @Test func `a card that waits for you comes to the front, also from another list`() throws {
    try load("abc")
    board.find("c")
    #expect(order == "cab")
    board.show(.resolved)
    board.find("b")
    #expect(board.arrangement == .stack)
    #expect(order == "bca")
  }

  @Test func `in all cards it is opened, and stays open`() throws {
    try load("ab")
    board.show(.all)
    board.find("b")
    board.find("b")
    #expect(board.arrangement == .all)
    #expect(try board.isUnfolded(held("b")))
    #expect(try !board.isUnfolded(held("a")))
  }

  @Test(arguments: [(Item.Status.needsAgent, Arrangement.working), (.resolved, .resolved)])
  func `a card that waits no more is opened in its list`(
    status: Item.Status, list: Arrangement
  ) throws {
    try load("ab")
    try change("b") { $0.status = status }
    board.find("b")
    #expect(board.arrangement == list)
    #expect(try board.isUnfolded(held("b")))
  }

  @Test func `a filter that hides it is taken off; a card that is gone changes nothing`() throws {
    load([
      try TestDesk.fresh("a") { $0.humanPriority = 1 },
      try TestDesk.fresh("b") { $0.humanPriority = 3 },
    ])
    desk.filter = [1]
    board.find("gone")
    #expect(desk.filter == [1])
    board.find("b")
    #expect(desk.filter.isEmpty)
    #expect(order == "ba")
  }
}
