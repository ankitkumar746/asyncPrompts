import Foundation
import Testing

@testable import DeskCore

/// Messages that belong to no card: who gets them, what is sent, what comes back.
@MainActor @Suite(.timeLimit(.minutes(1))) struct MessagesTests {
  let test: TestDesk
  var desk: Desk { test.desk }
  private var hub: ScriptedHub { test.hub }

  init() throws {
    test = try TestDesk()
    test.desk.current = TestDesk.project
  }

  private static func session(
    _ id: String, _ delivery: DeliveryHealth = .channelLive, _ activity: Activity = .idle
  ) -> LiveSession {
    LiveSession(id: id, startedAt: 1, lastActiveAt: 2, delivery: delivery, activity: activity)
  }

  private func open(_ sessions: LiveSession...) {
    desk.apply(.projects([TestDesk.summary(TestDesk.project) { $0.sessions = sessions }]))
  }

  /// The card that keeps the messages to one session. `texts`: yours start with ">".
  private func kept(
    in id: String = "you-1", from seq: Int = 1, version: Int = 1, clientId: String? = nil,
    _ texts: String...
  ) throws -> Item {
    var item = try Fixtures.card("prompt")
    let model = try #require(item.thread.first)
    item.id = id
    item.version = version
    item.thread = texts.enumerated().map { index, text in
      var message = model
      message.seq = seq + index
      message.author = text.hasPrefix(">") ? .human : .agent
      message.text = text.hasPrefix(">") ? String(text.dropFirst()) : text
      message.clientId = message.author == .human ? clientId : nil
      return message
    }
    return item
  }

  private func load(_ items: Item...) { TestDesk.events(items).forEach(desk.apply) }

  // MARK: who gets it

  @Test func `a message goes to the session active last, until you pick another`() {
    open(Self.session("new"), Self.session("old"))
    #expect(desk.recipient?.id == "new")
    desk.pickRecipient("old")
    #expect(desk.recipient?.id == "old")
    // It ended.
    open(Self.session("new"))
    #expect(desk.recipient?.id == "new")
  }

  @Test func `picking the one active last follows whichever that is`() {
    open(Self.session("a"), Self.session("b"))
    desk.pickRecipient("a")
    open(Self.session("b"), Self.session("a"))
    #expect(desk.recipient?.id == "b")
  }

  @Test func `another project has its own sessions`() {
    open(Self.session("a"), Self.session("b"))
    desk.pickRecipient("b")
    desk.current = "blog"
    #expect(desk.recipient == nil)
    desk.current = TestDesk.project
    #expect(desk.recipient?.id == "a")
  }

  @Test(arguments: [
    (DeliveryHealth.channelLive, Activity.idle, Reach.live),
    (.channelLive, .unknown, .live), (.channelLive, .busy, .busy),
    (.channelUnconfirmed, .idle, .unconfirmed), (.channelUnconfirmed, .busy, .busy),
    (.poll, .idle, .away), (.poll, .busy, .away), (.other, .idle, .away),
  ])
  func `whether Claude sees it at once`(
    delivery: DeliveryHealth, activity: Activity, reach: Reach
  ) {
    open(Self.session("a", delivery, activity))
    #expect(desk.reach == reach)
    #expect((desk.reach.trouble == nil) == (reach != .away))
  }

  @Test func `without a session there is nobody to write to, and it says so`() {
    #expect(desk.reach == .nobody)
    #expect(desk.reach.trouble?.contains("No Claude session is open") == true)
  }

  // MARK: sending

  @Test func `a message goes out trimmed, to the session shown, and leaves the field`() async throws
  {
    open(Self.session("a"), Self.session("b"))
    let card = try kept(">Add a CSV export")
    hub.answer = { _ in try Self.reply(card) }
    desk.message = "  Add a CSV export\n"
    await desk.sendMessage()
    guard case .prompt("Add a CSV export", nil, "a", _) = hub.asked.first else { throw Unexpected() }
    #expect(desk.message.isEmpty)
    #expect(desk.messages.map(\.message.text) == ["Add a CSV export"])
    #expect(desk.messageError == nil)
  }

  @Test(arguments: ["", " \n "])
  func `nothing is sent when there is nothing to say`(text: String) async {
    open(Self.session("a"))
    desk.message = text
    await desk.sendMessage()
    #expect(hub.asked.isEmpty)
  }

  @Test func `nothing is sent to a session that would not see it`() async {
    desk.message = "Hi"
    await desk.sendMessage()
    open(Self.session("a", .poll))
    await desk.sendMessage()
    #expect(hub.asked.isEmpty)
    #expect(desk.message == "Hi")
  }

  @Test func `with no answer from the hub the text stays, and a second try is the same one`()
    async throws
  {
    open(Self.session("a"))
    desk.message = "Hi"
    await desk.sendMessage()
    #expect(desk.message == "Hi")
    #expect(desk.messageError != nil)
    await desk.sendMessage()
    let ids = hub.asked.map { if case .prompt(_, _, _, let id) = $0 { id } else { "" } }
    #expect(ids.count == 2 && ids[0] == ids[1])
  }

  @Test func `one that arrived though its reply was lost leaves the field`() async throws {
    open(Self.session("a"))
    desk.message = "Hi"
    await desk.sendMessage()
    guard case .prompt(_, _, _, let id) = hub.asked.first else { throw Unexpected() }
    load(try kept(clientId: id, ">Hi"))
    #expect(desk.message.isEmpty)
    #expect(desk.messageError == nil)
  }

  @Test(arguments: [("not_found", "has ended"), ("invalid_state", "No Claude session is open")])
  func `a refusal is told in words about sessions, not cards`(code: String, words: String) async {
    open(Self.session("a"))
    hub.answer = { _ in throw HubError(code: code, message: "raw words") }
    desk.message = "Hi"
    await desk.sendMessage()
    #expect(desk.messageError?.contains(words) == true)
    #expect(desk.message == "Hi")
  }

  @Test func `what you wrote is kept per project, also when its cards come afresh`() throws {
    open(Self.session("a"))
    desk.message = "Half a tho"
    load(try TestDesk.card("a"))
    #expect(desk.message == "Half a tho")
    desk.current = "blog"
    #expect(desk.message.isEmpty)
    desk.current = TestDesk.project
    #expect(desk.message == "Half a tho")
  }

  // MARK: what was said

  @Test func `messages to every session, in the order they were written, and none is a card`()
    throws
  {
    load(
      try kept(in: "you-1", from: 1, ">One", "Yes"), try kept(in: "you-2", from: 9, ">Three"),
      try kept(in: "you-3", from: 5, ">Two"), try TestDesk.card("a"))
    #expect(desk.messages.map(\.message.text) == ["One", "Yes", "Two", "Three"])
    #expect(desk.needs.map(\.id) == ["a"])
    #expect(desk.working.isEmpty && desk.resolved.isEmpty)
  }

  @Test func `a reply is new until you have seen it`() throws {
    var told: [String: Int] = [:]
    desk.onSeen = { told = $0 }
    load(try kept(">One"))
    #expect(!desk.hasNewReply)
    desk.apply(.card(project: TestDesk.project, try kept(version: 2, ">One", "Yes")))
    #expect(desk.hasNewReply)
    desk.sawReplies()
    #expect(!desk.hasNewReply)
    #expect(told == [TestDesk.project: 2])
    desk.apply(.card(project: TestDesk.project, try kept(version: 3, ">One", "Yes", "Done")))
    #expect(desk.hasNewReply)
  }

  private static func reply(_ item: Item) throws -> String {
    #"{"duplicate":false,"item":\#(String(decoding: try JSONEncoder().encode(item), as: UTF8.self))}"#
  }
}

extension MessagesTests {
  @Test func `sessions are counted as they started, and each says what it does`() {
    let first = LiveSession(
      id: "a", startedAt: 1, lastActiveAt: 9, delivery: .channelLive, activity: .busy)
    let second = LiveSession(
      id: "b", startedAt: 5, lastActiveAt: 6, delivery: .poll, activity: .idle)
    desk.apply(.projects([TestDesk.summary(TestDesk.project) { $0.sessions = [first] }]))
    #expect(desk.name(of: first) == "Claude")
    desk.apply(.projects([TestDesk.summary(TestDesk.project) { $0.sessions = [second, first] }]))
    #expect(desk.name(of: first) == "Session 1")
    #expect(desk.name(of: second) == "Session 2")
    #expect(desk.line(about: first).hasSuffix("busy now"))
    #expect(desk.line(about: second).hasPrefix("latest active · started "))
    #expect(desk.line(about: second).hasSuffix("no live delivery"))
  }

  @Test(
    arguments: [
      (.pending, false, "waiting"), (.pushed, false, "sent"),
      (.delivered, false, "delivered"), (.pending, true, "waiting: that session has ended"),
      (.delivered, true, "delivered"), (.other, false, nil),
    ] as [(Message.Delivery, Bool, String?)])
  func `how far a message of yours has got`(
    delivery: Message.Delivery, isGone: Bool, words: String?
  ) throws {
    var message = try #require(Fixtures.card("prompt").thread.first)
    message.delivery = delivery
    #expect(Desk.Said(message: message, isGone: isGone).progress == words)
    message.author = .agent
    #expect(Desk.Said(message: message, isGone: isGone).progress == nil)
  }

  @Test func `cards Claude posted after a message stand under its last answer`() throws {
    func card(_ id: String, at time: Int) throws -> Item {
      try TestDesk.fresh(id) { $0.createdAt = time }
    }
    var kept = try Fixtures.card("prompt")
    let model = try #require(kept.thread.first)
    kept.thread = [(Author.human, 10), (.agent, 12), (.agent, 14), (.human, 20)]
      .enumerated().map { index, said in
        var message = model
        (message.seq, message.author, message.at) = (index + 1, said.0, said.1)
        return message
      }
    let items = [
      kept, try card("before", at: 9), try card("first", at: 10), try card("second", at: 19),
      try card("third", at: 20),
    ]
    TestDesk.events(items).forEach(desk.apply)
    #expect(desk.newCards.mapValues { $0.map(\.id) } == [3: ["first", "second"], 4: ["third"]])
  }
}
