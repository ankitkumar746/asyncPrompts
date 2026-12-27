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

  @Test func `says when it was created, and once Claude changed it when that was`() throws {
    let day = 24 * 60 * 60 * 1000
    let created = 1_790_000_000_000
    let now = Date(timeIntervalSince1970: Double(created) / 1000 + 60)
    let new = try TestDeskCard.make {
      $0.createdAt = created
      $0.agentAt = nil
    }
    let time = Date(timeIntervalSince1970: Double(created) / 1000)
      .formatted(date: .omitted, time: .shortened)
    #expect(new.timeWords(now: now) == "Created \(time)")
    let changed = try TestDeskCard.make {
      $0.createdAt = created
      $0.agentAt = created + 3 * day
    }
    #expect(changed.createdWords(now: now) == "Created \(time)")
    #expect(changed.timeWords(now: now + 3 * 86400) == "Updated \(time)")
    // On another day, the day too.
    let earlier = try #require(changed.timeWords(now: now + 9 * 86400))
    #expect(earlier.hasPrefix("Updated ") && earlier.hasSuffix(time))
    #expect(earlier.count > "Updated \(time)".count)
    // Only the heading is here yet.
    let brief = try TestDeskCard.make {
      $0.createdAt = nil
      $0.agentAt = nil
    }
    #expect(brief.timeWords(now: now) == nil)
  }

  @Test func `says when an answer has to wait for a session`() throws {
    guard case .session(_, var session) = try Fixtures.event("event-session") else { return }
    session.ended = true
    let gone = try TestDeskCard.make { $0.ownerGone = true }
    let asked = try TestDeskCard.make {
      $0.ownerGone = true
      $0.status = .needsHuman
    }
    let closed = "The window that asked is closed."
    #expect(gone.waitNote(session) == closed)
    #expect(asked.waitNote(session)?.contains("until you open Claude in this folder") == true)
    session.ended = nil
    #expect(gone.waitNote(session) == closed)
    #expect(asked.waitNote(session) == closed + " After you answer, you can send it to the open one.")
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

  @Test func `an answered card says what you picked, until Claude changes the options`() throws {
    var card = try Fixtures.card("single_choice")
    #expect(card.settled == nil)
    var pick = said(3, .human)
    pick.choices = [ChoiceRef(id: "bank", label: "Bank transfer")]
    card.thread += [said(2, .human, "Which is cheaper?"), pick]
    #expect(card.settled == "You picked: Bank transfer")
    // Claude comes back with something else on the same card.
    var reply = said(4, .agent, "Done. Please test it.")
    reply.changes = ["title", "priority"]
    card.thread += [reply, said(5, .human, "It works.")]
    #expect(card.settled == "You picked: Bank transfer")
    for change in ["options", "allowOther"] {
      var narrowed = said(6, .agent)
      narrowed.changes = [change]
      var asksAgain = card
      asksAgain.thread.append(narrowed)
      #expect(asksAgain.settled == nil)
    }
  }

  @Test func `an answered suggestion says so, until Claude changes it`() throws {
    var card = try Fixtures.openSuggestion()
    #expect(card.settled == nil)
    for (verdict, words) in [(Verdict.approve, "You approved this"), (.reject, "You rejected this")]
    {
      var answer = said(2, .human)
      answer.verdict = verdict
      card.thread = [card.thread[0], answer, said(3, .agent, "On it.")]
      #expect(card.settled == words)
    }
    var priority = said(4, .agent)
    priority.changes = ["priority"]
    card.thread.append(priority)
    #expect(card.settled == "You rejected this")
    var rewritten = said(5, .agent)
    rewritten.changes = ["background"]
    card.thread.append(rewritten)
    #expect(card.settled == nil)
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
    _ messages: [Message], keeping kept: Talk.Kept? = nil, _ change: (inout Item) -> Void = { _ in }
  )
    throws -> Talk
  {
    let item = try TestDeskCard.make {
      $0.thread = [said(0, .agent, nil, .post)] + messages
      change(&$0)
    }
    return Talk(item, keeping: kept)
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
    #expect(closed.nextStep == Array(10...29))
    let once = try talk(messages, keeping: .init(seqs: Set(10...30), after: 30))
    #expect(once.shown.map(\.seq) == Array(10...30))
    #expect(once.folded == 9)
    #expect(once.nextStep == Array(1...9))
    let twice = try talk(messages, keeping: .init(seqs: Set(1...30), after: 30))
    #expect(twice.folded == 0)
    #expect(twice.nextStep == [])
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
    let all = Talk.Kept(seqs: [], after: 0)
    let open = try talk(messages, keeping: all) {
      $0.resolution = Resolution(state: .proposed, by: .agent)
    }
    #expect(open.shown.map(\.seq) == [1, 2, 3])
    #expect(try talk(messages, keeping: all).shown.map(\.seq) == [1, 2, 3, 4])
  }

  // MARK: addresses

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
