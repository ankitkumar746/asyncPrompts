import Foundation
import Testing

@testable import DeskCore

@Suite struct CardWordsTests {
  // MARK: what a card says about itself

  @Test(arguments: [
    ("Drop `coupons_v1`?", "Drop coupons_v1?"), ("**Now** or _later_", "Now or later"),
    ("See [docs](https://example.com)", "See docs"), ("Two\n lines", "Two lines"),
    ("snake_case stays", "snake_case stays"), ("**", "**"),
  ])
  func `a title has no Markdown marks`(title: String, shown: String) throws {
    let item = try TestDeskCard.make { $0.title = title }
    #expect(item.shownTitle == shown)
  }

  @Test func `your own name for a card is shown as you typed it`() throws {
    #expect(try TestDeskCard.make { $0.humanTitle = "My *card*" }.shownTitle == "My *card*")
  }

  @Test func `says where a card stands`() throws {
    let new = try TestDeskCard.make { $0.status = .needsHuman }
    #expect(new.standing == "New from Claude")  // The fixture holds an answer of the human.
    #expect(
      try TestDeskCard.make {
        $0.thread = [$0.thread[0]]
        $0.status = .needsHuman
      }.standing == "")
    #expect(try TestDeskCard.make { _ in }.standing == "Waits for another card")
    #expect(try TestDeskCard.make { $0.work = nil }.standing == "Claude is working")
    #expect(try TestDeskCard.make { $0.status = .resolved }.standing == "Resolved")
  }

  @Test func `says when an answer has to wait for a session`() throws {
    guard case .session(_, var session) = try Fixtures.event("event-session") else { return }
    session.ended = true
    let gone = try TestDeskCard.make { $0.ownerGone = true }
    #expect(gone.waitNote(session) == "Waits for your next Claude Code session in this folder.")
    session.ended = nil
    #expect(gone.waitNote(session)?.hasPrefix("The session that asked is gone.") == true)
    #expect(try TestDeskCard.make { $0.ownerGone = false }.waitNote(session) == nil)
    session.ended = true
    #expect(try TestDeskCard.make { $0.status = .resolved }.waitNote(session) == nil)
  }

  @Test func `the empty field says what goes in it`() throws {
    #expect(try TestDeskCard.make { _ in }.fieldHint == "Your answer…")
    #expect(try Fixtures.card("single_choice").fieldHint == "Add a note…")
    let proposal = try TestDeskCard.make {
      $0.resolution = Resolution(state: .proposed, by: .agent)
    }
    #expect(proposal.fieldHint == "Or reply…")
  }

  @Test func `says what you picked`() {
    var message = said(1, .human)
    #expect(message.picked == nil)
    message.choices = [ChoiceRef(id: "a", label: "Card"), ChoiceRef(id: "b", label: "Bank")]
    message.other = "Cash"
    #expect(message.picked == "Card, Bank, Cash")
    message.choices = nil
    message.other = nil
    message.verdict = .reject
    #expect(message.picked == "Rejected")
  }

  // MARK: the conversation

  private func said(
    _ seq: Int, _ author: Author, _ text: String? = nil, _ event: Message.Event = .reply
  )
    -> Message
  { Message(id: "m\(seq)", seq: seq, author: author, event: event, at: seq, text: text) }

  private func talk(
    _ messages: [Message], from first: Int? = nil, _ change: (inout Item) -> Void = { _ in }
  )
    throws -> Talk
  {
    let item = try TestDeskCard.make {
      $0.thread = [said(0, .agent, nil, .post)] + messages
      change(&$0)
    }
    return Talk(item, from: first)
  }

  @Test func `shows the latest from each side, in order, and counts the rest`() throws {
    let messages = [
      said(1, .human, "a"), said(2, .agent, "b"), said(3, .human, "c"), said(4, .agent, "d"),
      said(5, .agent, "e"),
    ]
    let talk = try talk(messages)
    #expect(talk.shown.map(\.seq) == [3, 5])
    #expect(talk.folded == 3)
  }

  @Test func `earlier ones come from the newest on`() throws {
    let messages = (1...30).map { said($0, .agent, "\($0)") }
    let closed = try talk(messages)
    #expect(closed.shown.map(\.seq) == [30])
    #expect(closed.firstOfNextStep == 30 - Talk.step)
    let once = try talk(messages, from: closed.firstOfNextStep)
    #expect(once.shown.map(\.seq) == Array(10...30))
    #expect(once.folded == 9)
    let twice = try talk(messages, from: once.firstOfNextStep)
    #expect(twice.folded == 0)
    #expect(twice.firstOfNextStep == nil)
  }

  @Test func `a new message takes none away that you opened`() throws {
    let messages = (1...6).map { said($0, .agent, "\($0)") }
    #expect(try talk(messages, from: 4).shown.map(\.seq) == [4, 5, 6])
    #expect(
      try talk(messages + [said(7, .agent, "New")], from: 4).shown.map(\.seq) == [4, 5, 6, 7])
  }

  @Test func `a card nobody wrote on has no conversation`() throws {
    #expect(try talk([]).shown.isEmpty)
  }

  @Test func `messages with nothing to read are left out`() throws {
    var rewrite = said(3, .agent)
    rewrite.changes = ["priority", "options"]
    var priority = said(4, .agent)
    priority.changes = ["priority"]
    let talk = try talk([said(1, .agent, "Hello"), said(2, .agent), rewrite, priority])
    #expect(talk.shown.map(\.happening) == ["Claude changed this card"])
    #expect(talk.folded == 1)
  }

  @Test func `a proposal that waits for you is not shown twice; an old one is`() throws {
    let messages = [
      said(1, .agent, "First", .propose), said(2, .human, "No"), said(3, .agent, "Fixed"),
      said(4, .agent, "Second", .propose),
    ]
    let open = try talk(messages, from: 1) {
      $0.resolution = Resolution(state: .proposed, by: .agent)
    }
    #expect(open.shown.map(\.seq) == [1, 2, 3])
    #expect(try talk(messages, from: 1).shown.map(\.seq) == [1, 2, 3, 4])
  }

  // MARK: addresses and keys

  @Test(arguments: [
    "http://127.0.0.1:4545/x?code=1", "http://localhost:1/", "HTTP://LOCALHOST/",
  ])
  func `a page on this Mac may be opened`(address: String) { #expect(localPage(address) != nil) }

  @Test(arguments: [
    "https://127.0.0.1/", "http://example.com/", "http://127.0.0.1.example.com/",
    "http://127.0.0.1@example.com/", "http://me@127.0.0.1/", "file:///etc/hosts",
    "x-apple.systempreferences:", "javascript:alert(1)", "//127.0.0.1/", "", "http://",
  ])
  func `any other address may not`(address: String) { #expect(localPage(address) == nil) }

  @Test func `only a hub in a temporary folder takes the check's orders`() {
    #expect(isTemporary(socket: "/private/var/folders/_k/x/T/ap-check-1/home/hub.sock"))
    #expect(isTemporary(socket: "/private/tmp/ap/hub.sock"))
    #expect(!isTemporary(socket: "/Users/me/.asyncPrompts/hub.sock"))
    #expect(!isTemporary(socket: "/private/tmp/../../Users/me/.asyncPrompts/hub.sock"))
    #expect(!isTemporary(socket: ""))
  }

  private func key(
    _ key: WindowKey.Key, command: Bool = false, isRepeat: Bool = false, typing: Bool = false,
    composing: Bool = false
  ) -> WindowKey {
    WindowKey(key, command: command, isRepeat: isRepeat, typing: typing, composing: composing)
  }

  @Test func `Return writes a new line and only Command+Return sends, once`() {
    #expect(key(.enter, typing: true) == .newLine)
    #expect(key(.enter) == .passedOn)
    #expect(key(.enter, command: true, typing: true) == .send)
    #expect(key(.enter, command: true) == .send)
    #expect(key(.enter, command: true, isRepeat: true, typing: true) == .ignored)
  }

  @Test func `letters that are still being chosen keep every key`() {
    for pressed in [WindowKey.Key.enter, .escape, .sideways, .scrolling(.lineDown)] {
      #expect(key(pressed, command: true, typing: true, composing: true) == .passedOn)
    }
  }

  @Test func `Escape closes; other keys move in a text, or scroll the list`() {
    #expect(key(.escape) == .close)
    #expect(key(.escape, typing: true) == .close)
    for scroll in [WindowKey.Scroll.lineUp, .lineDown, .pageUp, .pageDown] {
      #expect(key(.scrolling(scroll), typing: true) == .passedOn)
      #expect(key(.scrolling(scroll), isRepeat: true) == .scroll(scroll))
    }
    #expect(key(.sideways, typing: true) == .passedOn)
    #expect(key(.sideways) == .ignored)
    #expect(key(.other) == .passedOn)
  }
}

/// The fixture's question, changed: one Claude works on, with an answer of the human.
enum TestDeskCard {
  static func make(_ change: (inout Item) -> Void) throws -> Item {
    var item = try Fixtures.card("question")
    item.humanTitle = nil
    change(&item)
    return item
  }
}
