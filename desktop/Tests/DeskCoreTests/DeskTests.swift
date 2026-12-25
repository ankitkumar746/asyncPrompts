import Foundation
import Testing

@testable import DeskCore

/// Stands in for the link: keeps what it is asked until the test answers.
@MainActor final class FakeHub: HubSending {
  struct Request: Equatable {
    var action: DeskAction
    var project: String
  }
  private(set) var requests: [Request] = []
  private var waiting: [CheckedContinuation<Data, any Error>] = []

  func send(_ action: DeskAction, in project: String) async throws -> Data {
    requests.append(Request(action: action, project: project))
    return try await withCheckedThrowingContinuation { waiting.append($0) }
  }

  /// Answers the oldest request that has no answer yet.
  func refuse(_ code: String) {
    answer(.failure(HubError(code: code, message: "raw words")))
  }
  func accept(_ item: Item) throws {
    let item = String(decoding: try JSONEncoder().encode(item), as: UTF8.self)
    reply(#"{"item":\#(item)}"#)
  }
  func reply(_ json: String) { answer(.success(Data(json.utf8))) }

  /// The connection ends: whatever still waits gets no answer.
  func hangUp() { while !waiting.isEmpty { refuse("gone") } }

  private func answer(_ result: Result<Data, any Error>) {
    guard !waiting.isEmpty else {
      Issue.record("nothing was asked")
      return
    }
    waiting.removeFirst().resume(with: result)
  }

  /// The answers sent so far.
  var answers: [ReplyInput] {
    requests.compactMap { if case .reply(_, let input) = $0.action { input } else { nil } }
  }
  /// The cards asked for whole so far.
  var cardsAsked: [String] {
    requests.compactMap { if case .card(let item) = $0.action { item } else { nil } }
  }
}

private let shop = "shop"

@MainActor @Suite(.timeLimit(.minutes(1))) struct DeskTests {
  private let folder: TempFolder
  private let hub = FakeHub()
  private let desk: Desk

  init() throws {
    folder = try TempFolder()
    desk = Desk(hub: hub, drafts: Drafts(file: Self.file(in: folder)))
    desk.current = shop
  }

  private static func file(in folder: TempFolder) -> URL {
    URL(filePath: folder.path).appending(path: "drafts.json")
  }

  // MARK: helpers

  private func card(
    of kind: String = "question", _ id: String, version: Int = 1,
    _ change: (inout Item) -> Void = { _ in }
  ) throws -> Item {
    var item = kind == "suggestion" ? try Fixtures.openSuggestion() : try Fixtures.card(kind)
    item.id = id
    item.version = version
    if !item.isBrief { item.status = .needsHuman }
    item.pinned = nil
    change(&item)
    return item
  }

  /// The project as the hub sends it when it is opened.
  private func load(_ items: [Item], in project: String = shop) {
    desk.apply(.cards(project: project, ids: items.map(\.id)))
    for item in items { desk.apply(.card(project: project, item)) }
    desk.apply(.ready(project: project))
  }

  /// The card once the hub took the answer it was sent last.
  private func answered(_ item: Item) throws -> Item {
    let clientId = try #require(hub.answers.last?.clientId)
    return try change(item) {
      $0.status = .needsAgent
      var message = try #require($0.thread.first)
      message.id = "m\(90 + $0.version)"
      message.author = .human
      message.event = .reply
      message.clientId = clientId
      $0.thread.append(message)
    }
  }

  /// The card after a change.
  private func change(_ item: Item, _ change: (inout Item) throws -> Void) rethrows -> Item {
    var item = item
    item.version += 1
    try change(&item)
    return item
  }

  /// Presses Send: the request has gone out when this returns.
  private func pressSend(_ id: String) -> Task<Void, Never> {
    Task.immediate { await desk.send(id) }
  }

  /// Does what should ask the hub nothing. If it does ask, the test fails instead of waiting.
  private func unanswered(_ press: @escaping @MainActor () async -> Void) async {
    let pressing = Task.immediate { await press() }
    hub.hangUp()
    await pressing.value
  }

  private func until(_ check: () -> Bool) async throws {
    while !check() { try await Task.sleep(for: .milliseconds(2)) }
  }

  // MARK: the cards held

  @Test func `an older version of a card never replaces a newer one`() throws {
    load([try card("a", version: 5) { $0.title = "new" }])
    desk.apply(.card(project: shop, try card("a", version: 4) { $0.title = "old" }))
    #expect(desk.needs.map(\.title) == ["new"])
  }

  @Test func `the same version replaces, because the session may have gone`() throws {
    load([try card("a") { $0.ownerGone = false }])
    desk.apply(.card(project: shop, try card("a") { $0.ownerGone = true }))
    #expect(desk.needs.map(\.ownerGone) == [true])
  }

  @Test func `a list of cards starts afresh: lower versions count, others leave`() throws {
    load([try card("a", version: 9) { $0.title = "old" }, try card("b", version: 9)])
    desk.apply(.cards(project: shop, ids: ["a", "c"]))
    // Still shown until it comes, so nothing flickers or changes place.
    #expect(desk.needs.map(\.title) == ["old"])
    desk.apply(.card(project: shop, try card("a", version: 1) { $0.title = "new" }))
    #expect(desk.needs.map(\.title) == ["new"])
    desk.apply(.card(project: shop, try card("c")))
    desk.apply(.ready(project: shop))
    #expect(desk.needs.map(\.id) == ["a", "c"])
  }

  @Test func `a card that is listed but does not come is let go`() throws {
    load([try card("a"), try card("b")])
    desk.apply(.cards(project: shop, ids: ["a", "b"]))
    desk.apply(.card(project: shop, try card("b")))
    desk.apply(.ready(project: shop))
    #expect(desk.needs.map(\.id) == ["b"])
  }

  @Test func `pinned cards first, then as created, and a new card last`() throws {
    let items = [
      try card("a"), try card("b") { $0.status = .needsAgent }, try card("c") { $0.pinned = true },
      try card("d") {
        $0.status = .needsAgent
        $0.pinned = true
      }, try card("e"),
    ]
    load(items)
    desk.apply(.card(project: shop, try card("f")))
    desk.apply(.card(project: shop, change(items[0]) { $0.title = "changed" }))
    #expect(desk.needs.map(\.id) == ["c", "a", "e", "f"])
    #expect(desk.working.map(\.id) == ["d", "b"])
  }

  @Test func `resolved cards: the last one closed first`() throws {
    func closed(_ id: String, at: Int) throws -> Item {
      try card(of: "brief", id) { $0.resolution.at = at }
    }
    load([try closed("a", at: 10), try closed("b", at: 30), try closed("c", at: 20)])
    #expect(desk.resolved.map(\.id) == ["b", "c", "a"])
  }

  @Test func `the hub's status says where a card belongs`() throws {
    load([
      // Claude proposes to close it: the human's move. Its session being gone changes nothing.
      try Fixtures.card("suggestion"),
      try Fixtures.card("question"),
      try Fixtures.card("brief-open"),
      try Fixtures.card("brief"),
    ])
    #expect(desk.needs.map(\.id) == ["dark-mode"])
    #expect(desk.working.map(\.id) == ["shop-name", "countries"])
    #expect(desk.resolved.map(\.id) == ["old-result"])
  }

  @Test func `messages from the web page's prompt bar are not cards`() throws {
    load([try Fixtures.card("prompt"), try card("a")])
    #expect(desk.needs.map(\.id) == ["a"])
    #expect(desk.working.isEmpty)
  }

  @Test func `new from Claude: needs you, and you have written on it`() throws {
    let asked = try card(of: "result", "a")
    #expect(!asked.isNewFromClaude)
    let question = try card("b")  // the human wrote, then Claude
    #expect(question.isNewFromClaude)
    #expect(!change(question) { $0.status = .needsAgent }.isNewFromClaude)
  }

  // MARK: projects

  @Test func `projects and the session are kept as they come`() throws {
    desk.apply(try Fixtures.event("event-projects"))
    #expect(desk.projects.map(\.name) == ["shop"])
    guard case .session(_, let session) = try Fixtures.event("event-session") else {
      throw Unexpected()
    }
    desk.apply(.session(project: "other", session))
    #expect(desk.session(of: "a") == nil)
    desk.apply(.session(project: shop, session))
    #expect(desk.session(of: "a") == session)
  }

  @Test func `switching project lets go of the old one's cards, and ignores what still comes`()
    throws
  {
    load([try card("a")])
    desk.onScreen = ["a"]
    desk.current = "blog"
    #expect(desk.needs.isEmpty)
    #expect(desk.onScreen.isEmpty)
    desk.apply(.card(project: shop, try card("b")))
    #expect(desk.needs.isEmpty)
    load([try card("c")], in: "blog")
    #expect(desk.needs.map(\.id) == ["c"])
  }

  @Test func `switching project lets go of the session, the failed loads and the filter's memory`()
    async throws
  {
    guard case .session(_, let session) = try Fixtures.event("event-session") else {
      throw Unexpected()
    }
    desk.apply(.session(project: shop, session))
    desk.filter = [1]
    load([try card(of: "brief-open", "a") { $0.humanPriority = 1 }])
    desk.onScreen = ["a"]
    hub.refuse("not_found")
    try await until { desk.errors["a"] != nil }

    desk.current = "blog"
    #expect(desk.session(of: "a") == nil)
    #expect(desk.errors.isEmpty)
    let other = try card("a") { $0.humanPriority = 3 }
    load([other], in: "blog")
    #expect(!desk.shows(other))
  }

  @Test func `a project that is gone is let go, its drafts are not`() throws {
    load([try card("a")])
    desk[draft: "a"].text = "Hm"
    desk.apply(.missing(project: "blog"))
    #expect(desk.current == shop)
    desk.apply(.missing(project: shop))
    #expect(desk.current == nil)
    #expect(desk.needs.isEmpty)
    #expect(desk.drafts[shop, "a"].text == "Hm")
  }

  // MARK: the filter

  @Test func `filter None shows cards without a priority`() throws {
    let first = try card("a") { $0.agentPriority?.level = 1 }
    let mine = try card("b") { $0.humanPriority = 3 }
    let none = try card(of: "result", "c")
    load([first, mine, none])
    func shown() -> [String] { desk.needs.filter(desk.shows).map(\.id) }
    #expect(shown() == ["a", "b", "c"])
    desk.filter = [0]
    #expect(shown() == ["c"])
    desk.filter = [1, 0]
    #expect(shown() == ["a", "c"])
    desk.filter = [2]  // Claude's priority for "b", but the human's own wins
    #expect(shown() == [])
  }

  @Test func `a shown card stays until the filter changes, also when its priority does`() throws {
    let item = try card("a") { $0.agentPriority?.level = 1 }
    load([item])
    desk.filter = [1]
    let lower = change(item) { $0.agentPriority?.level = 3 }
    desk.apply(.card(project: shop, lower))
    #expect(desk.shows(lower))
    desk.filter = [1, 2]
    #expect(!desk.shows(lower))
  }

  // MARK: sending

  @Test func `the draft goes only when the hub accepted it`() async throws {
    let item = try card(of: "single_choice", "a")
    load([item])
    desk[draft: "a"] = Answer.toggle("card", in: Draft(text: "For now."), for: item)
    let sending = pressSend("a")
    #expect(desk[draft: "a"].picks == ["card"])
    #expect(desk.isSending("a"))
    #expect(hub.requests.map(\.project) == [shop])
    #expect(hub.answers.map(\.choices) == [["card"]])

    try hub.accept(answered(item))
    await sending.value
    #expect(desk[draft: "a"] == Draft())
    #expect(!desk.isSending("a"))
    #expect(desk.needs.isEmpty)
    #expect(desk.working.map(\.id) == ["a"])
  }

  @Test(arguments: ["gone", "unreadable", "internal"])
  func `without an answer the draft stays, and the next try is the same one`(code: String)
    async throws
  {
    let item = try card("a")
    load([item])
    desk[draft: "a"].text = "Corner"
    var sending = pressSend("a")
    hub.refuse(code)
    await sending.value
    #expect(desk[draft: "a"].text == "Corner")
    #expect(desk.errors["a"] != nil)

    sending = pressSend("a")
    #expect(desk.errors["a"] == nil)
    try #require(hub.answers.count == 2)
    #expect(hub.answers[0] == hub.answers[1])
    hub.refuse("gone")
    await sending.value

    desk[draft: "a"].text = "Corner shop"
    sending = pressSend("a")
    try #require(hub.answers.count == 3)
    #expect(hub.answers[2].clientId != hub.answers[1].clientId)
    try hub.accept(answered(item))
    await sending.value
    #expect(desk[draft: "a"] == Draft())
  }

  @Test func `with or without space around it, an answer is the same one`() async throws {
    load([try card("a")])
    for text in ["Yes", "Yes ", "\nYes"] {
      desk[draft: "a"].text = text
      let sending = pressSend("a")
      hub.refuse("gone")
      await sending.value
    }
    #expect(hub.answers.count == 3)
    #expect(Set(hub.answers.map(\.clientId)).count == 1)
  }

  /// Sends the draft, with no answer from the hub; returns the id it went with.
  private func lose(_ id: String) async throws -> String {
    let sending = pressSend(id)
    let clientId = try #require(hub.answers.last?.clientId)
    hub.refuse("gone")
    await sending.value
    return clientId
  }

  /// The card with answers of the human in its conversation.
  private func showing(_ clientIds: String..., on item: Item) -> Item {
    change(item) {
      for clientId in clientIds {
        var message = $0.thread[0]
        message.id = clientId
        message.author = .human
        message.event = .reply
        message.clientId = clientId
        $0.thread.append(message)
      }
    }
  }

  @Test func `of two tries with no answer, the first shows up: only the rest is left to send`()
    async throws
  {
    let item = try card(of: "single_choice", "a")
    load([item])
    desk[draft: "a"] = Answer.toggle("card", in: Draft(), for: item)
    let first = try await lose("a")
    desk[draft: "a"].text = "Only this year."
    let second = try await lose("a")
    #expect(first != second)

    let after = showing(first, on: item)
    load([after])
    #expect(desk[draft: "a"] == Draft(text: "Only this year."))
    #expect(desk.errors.isEmpty)
    load([showing(second, on: after)])
    #expect(desk[draft: "a"] == Draft())
  }

  @Test func `going back to an answer tried before is that answer again`() async throws {
    load([try card("a")])
    desk[draft: "a"].text = "Yes"
    let yes = try await lose("a")
    desk[draft: "a"].text = "No"
    _ = try await lose("a")
    desk[draft: "a"].text = "Yes"
    #expect(try await lose("a") == yes)
  }

  @Test func `the last 20 tries of a card are remembered`() async throws {
    load([try card("a")])
    var ids: [String] = []
    for number in 1...21 {
      desk[draft: "a"].text = "Try \(number)"
      ids.append(try await lose("a"))
    }
    desk[draft: "a"].text = "Try 2"
    #expect(try await lose("a") == ids[1])
    desk[draft: "a"].text = "Try 1"
    #expect(try await lose("a") != ids[0])
  }

  @Test func `a try the hub refused is over, one it had no time for is not`() async throws {
    load([try card("a")])
    desk[draft: "a"].text = "Yes"
    let first = try await lose("a")
    var sending = pressSend("a")
    hub.refuse("rate_limited")
    await sending.value
    #expect(try await lose("a") == first)
    sending = pressSend("a")
    hub.refuse("invalid_state")
    await sending.value
    #expect(try await lose("a") != first)
  }

  @Test func `after a conflict the same words are a new answer`() async throws {
    load([try card("a")])
    desk[draft: "a"].text = "Yes"
    let first = try await lose("a")
    let sending = pressSend("a")
    hub.refuse("conflict")
    await sending.value
    #expect(desk[draft: "a"].text == "Yes")
    #expect(try await lose("a") != first)
  }

  @Test func `two answers in a row are two answers`() async throws {
    var item = try card("a")
    load([item])
    for _ in 1...2 {
      desk[draft: "a"].text = "Go on"
      let sending = pressSend("a")
      item = try answered(item)
      try hub.accept(item)
      await sending.value
    }
    #expect(Set(hub.answers.map(\.clientId)).count == 2)
  }

  @Test func `conflict: picks dropped, text kept, and it says so`() async throws {
    let item = try card(of: "single_choice", "a")
    load([item])
    desk[draft: "a"] = Answer.toggle("card", in: Draft(text: "For now."), for: item)
    let sending = pressSend("a")
    hub.refuse("conflict")
    await sending.value
    #expect(desk[draft: "a"] == Draft(text: "For now."))
    #expect(desk.errors == ["a": "Claude changed this card. Check it and answer again."])
    desk[draft: "a"].text = "For now!"
    #expect(desk.errors["a"] != nil)
    desk[draft: "a"] = Answer.toggle("bank", in: desk[draft: "a"], for: item)
    #expect(desk.errors["a"] == nil)
  }

  @Test func `a pick made while a send is on its way outlives a conflict`() async throws {
    let item = try card(of: "single_choice", "a")
    load([item])
    desk[draft: "a"] = Answer.toggle("card", in: Draft(), for: item)
    let sending = pressSend("a")
    let changed = change(item) { $0.optionsVersion = 2 }
    desk.apply(.card(project: shop, changed))
    desk[draft: "a"] = Answer.toggle("bank", in: desk[draft: "a"], for: changed)
    hub.refuse("conflict")
    await sending.value
    #expect(desk[draft: "a"].picks == ["bank"])
  }

  @Test func `two quick sends of one card make one request`() async throws {
    load([try card("a"), try card("b")])
    desk[draft: "a"].text = "Yes"
    desk[draft: "b"].text = "No"
    let first = pressSend("a")
    let second = pressSend("a")
    let other = pressSend("b")
    #expect(hub.answers.map(\.text) == ["Yes", "No"])
    hub.hangUp()
    for sending in [first, second, other] { await sending.value }
    #expect(hub.requests.count == 2)
  }

  @Test func `with nothing to send nothing is sent`() async throws {
    load([try card("a")])
    await unanswered { await desk.send("a") }
    await unanswered { await desk.send("unknown") }
    #expect(hub.requests.isEmpty)
  }

  @Test func `what is typed while a send is on its way stays`() async throws {
    let item = try card(of: "single_choice", "a")
    load([item])
    desk[draft: "a"] = Answer.toggle("card", in: Draft(text: "Yes"), for: item)
    let sending = pressSend("a")
    desk[draft: "a"].text = "Yes, and one more thing"
    try hub.accept(answered(item))
    await sending.value
    #expect(desk[draft: "a"] == Draft(text: "Yes, and one more thing"))
  }

  @Test func `an Other text typed while a send is on its way stays`() async throws {
    let item = try card(of: "single_choice", "a")
    for option in ["card", Answer.other] {
      load([item])
      desk[draft: "a"] = Answer.toggle(option, in: Draft(other: "Cash"), for: item)
      let sending = pressSend("a")
      desk[draft: "a"].other = "Cash or gold"
      try hub.accept(answered(item))
      await sending.value
      #expect(desk[draft: "a"].other == "Cash or gold")
      #expect(desk[draft: "a"].picks == (option == "card" ? [] : [Answer.other]))
    }
  }

  @Test func `of several picks only the sent ones go`() async throws {
    let item = try card(of: "multi_choice", "a")
    // "Other" is not filled in, so it is not sent.
    var draft = Answer.toggle("in", in: Draft(), for: item)
    draft = Answer.toggle(Answer.other, in: draft, for: item)
    for added in [nil, "de"] {
      load([item])
      desk[draft: "a"] = draft
      let sending = pressSend("a")
      if let added { desk[draft: "a"] = Answer.toggle(added, in: draft, for: item) }
      try hub.accept(answered(item))
      await sending.value
      #expect(desk[draft: "a"].picks == (added.map { [$0] } ?? []))
    }
  }

  @Test func `a pick goes when it was sent without an Other the card no longer takes`()
    async throws
  {
    let item = try card(of: "multi_choice", "a") { $0.allowOther = false }
    load([item])
    desk[draft: "a"] = Draft(picks: ["in", Answer.other], other: "Cash", optionsVersion: 1)
    let sending = pressSend("a")
    #expect(hub.answers.map(\.choices) == [["in"]])
    try hub.accept(answered(item))
    await sending.value
    #expect(!desk[draft: "a"].picks.contains("in"))
    #expect(desk[draft: "a"].other == "Cash")
  }

  @Test func `the changed card may come before the reply, and the reply may be brief`()
    async throws
  {
    let item = try card("a")
    load([item])
    desk[draft: "a"].text = "Yes"
    let sending = pressSend("a")
    let after = try answered(item)
    desk.apply(.card(project: shop, after))
    #expect(desk[draft: "a"] == Draft())  // not shown among "working" with what was sent
    desk[draft: "a"].text = "More"
    try hub.accept(card(of: "brief-open", "a", version: after.version) { $0.ownerGone = false })
    await sending.value
    #expect(desk[draft: "a"].text == "More")
    #expect(desk.working == [after])
  }

  @Test func `a late reply to the first of two equal answers leaves the second alone`()
    async throws
  {
    let item = try card("a")
    load([item])
    desk[draft: "a"].text = "Go on"
    let first = pressSend("a")
    let after = try answered(item)
    desk.apply(.card(project: shop, after))
    desk[draft: "a"].text = "Go on"
    let second = pressSend("a")
    #expect(Set(hub.answers.map(\.clientId)).count == 2)

    try hub.accept(after)
    await first.value
    #expect(desk.isSending("a"))
    #expect(desk[draft: "a"].text == "Go on")
    hub.refuse("gone")
    await second.value
    #expect(desk[draft: "a"].text == "Go on")
    #expect(desk.errors["a"] != nil)
  }

  @Test func `an earlier answer that shows up does not end the wait for the one on its way`()
    async throws
  {
    let item = try card("a")
    load([item])
    desk[draft: "a"].text = "Yes"
    let first = try await lose("a")
    desk[draft: "a"].text = "No"
    let sending = pressSend("a")
    desk.apply(.card(project: shop, showing(first, on: item)))
    #expect(desk.isSending("a"))
    await unanswered { await desk.send("a") }
    #expect(hub.answers.map(\.text) == ["Yes", "No"])
    await sending.value
  }

  @Test func `a reply that comes after a newer card does not bring the old one back`()
    async throws
  {
    let item = try card("a")
    load([item])
    desk[draft: "a"].text = "Yes"
    let sending = pressSend("a")
    let after = try answered(item)
    let latest = change(after) { $0.status = .needsHuman }
    desk.apply(.card(project: shop, latest))
    try hub.accept(after)
    await sending.value
    #expect(desk.needs == [latest])
  }

  @Test func `a reply from before the cards were sent afresh changes no card`() async throws {
    let item = try card("a", version: 8)
    load([item])
    desk[draft: "a"].text = "Yes"
    let sending = pressSend("a")
    let fresh = try card("a", version: 1)
    load([fresh])
    try hub.accept(answered(item))
    await sending.value
    #expect(desk.needs == [fresh])
    #expect(desk[draft: "a"] == Draft())
  }

  @Test func `an answer that landed though its reply was lost is not kept as a draft`()
    async throws
  {
    var item = try card("a")
    load([item])
    desk[draft: "a"].text = "Yes"
    var sending = pressSend("a")
    hub.refuse("gone")
    await sending.value
    item = try answered(item)
    load([item])
    #expect(desk[draft: "a"] == Draft())
    #expect(desk.errors.isEmpty)

    // The same words again are a new answer.
    desk[draft: "a"].text = "Yes"
    sending = pressSend("a")
    try #require(hub.answers.count == 2)
    #expect(hub.answers[0].clientId != hub.answers[1].clientId)
    hub.refuse("gone")
    await sending.value
  }

  @Test(arguments: ["gone", "conflict", "internal", "invalid_state", "rate_limited"])
  func `an answer the card already shows did not fail, whatever the reply says`(code: String)
    async throws
  {
    let item = try card("a")
    load([item])
    desk[draft: "a"].text = "Yes"
    let sending = pressSend("a")
    desk.apply(.card(project: shop, try answered(item)))
    desk[draft: "a"].text = "More"
    hub.refuse(code)
    await sending.value
    #expect(desk.errors.isEmpty)
    #expect(desk[draft: "a"] == Draft(text: "More"))
  }

  @Test(arguments: ["gone", "invalid_state"])
  func `an answer to a card that was closed meanwhile says it was not taken`(code: String)
    async throws
  {
    let item = try card("a")
    load([item])
    desk[draft: "a"].text = "Yes"
    let sending = pressSend("a")
    let closed = try card(of: "brief", "a", version: 2)
    desk.apply(.card(project: shop, closed))
    hub.refuse(code)
    await sending.value
    #expect(desk.resolved == [closed])
    // Not that the text is kept: a closed card has no draft.
    #expect(
      desk.errors["a"] == "This card can't take that any more. It may be closed or full.")
  }

  @Test func `a closed card comes brief; its texts stay in sight until it is whole`() async throws {
    let open = try card("a") { $0.body = "What you read" }
    load([open, try card("b")])
    desk.onScreen = ["a"]
    for id in ["a", "b"] {
      desk.apply(.card(project: shop, try card(of: "brief", id, version: 2) { $0.title = "New" }))
    }
    let shown = try #require(desk.resolved.first { $0.id == "a" })
    #expect(shown.body == "What you read" && shown.thread == open.thread && !shown.isBrief)
    #expect(shown.title == "New" && shown.version == 2)
    // Out of sight, the texts would only take memory.
    #expect(desk.resolved.first { $0.id == "b" }?.isBrief == true)
    #expect(hub.cardsAsked == ["a"])
    let whole = try card("a", version: 2) {
      $0.status = .resolved
      $0.body = "And what came last"
    }
    hub.reply(String(decoding: try JSONEncoder().encode(whole), as: UTF8.self))
    for _ in 0..<200 where desk.resolved.first(where: { $0.id == "a" })?.body != whole.body {
      try await Task.sleep(for: .milliseconds(10))
    }
    #expect(desk.resolved.first { $0.id == "a" }?.body == "And what came last")
    #expect(hub.cardsAsked == ["a"])
  }

  @Test func `a closed card that keeps its old texts says so, and can be asked for again`()
    async throws
  {
    load([try card("a") { $0.body = "What you read" }])
    desk.onScreen = ["a"]
    desk.apply(.card(project: shop, try card(of: "brief", "a", version: 2)))
    hub.refuse("internal")
    try await until { desk.errors["a"] != nil }
    #expect(desk.errors["a"] == "The latest text of this card couldn't be loaded.")
    #expect(desk.resolved.first?.body == "What you read")
    #expect(hub.cardsAsked == ["a"])

    desk.onScreen = []
    desk.onScreen = ["a"]
    #expect(desk.errors["a"] == nil)
    #expect(hub.cardsAsked == ["a", "a"])
  }

  @Test func `a failure goes when the card is closed`() async throws {
    load([try card("a")])
    desk[draft: "a"].text = "Yes"
    let sending = pressSend("a")
    hub.refuse("gone")
    await sending.value
    load([try card(of: "brief", "a", version: 2)])
    #expect(desk.errors.isEmpty)
  }

  @Test func `the hub's own reply to an answer is understood`() async throws {
    let payment = try Fixtures.card("single_choice")
    load([payment])
    desk[draft: "payment"] = Answer.toggle("card", in: Draft(text: "For now."), for: payment)
    let sending = pressSend("payment")
    hub.reply(String(decoding: try Fixtures.reply("reply-reply").get(), as: UTF8.self))
    await sending.value
    #expect(desk.working.first?.thread.last?.text == "For now.")
    #expect(desk[draft: "payment"] == Draft())
  }

  @Test func `an answer sent again after the app quit is the same one`() async throws {
    for (kind, text) in [("question", "Yes"), ("result", "")] {
      let item = try card(of: kind, "a")
      load([item])
      desk[draft: "a"].text = text
      let sending = pressSend("a")  // no reply: the app quits here

      let hub2 = FakeHub()
      let desk2 = Desk(hub: hub2, drafts: Drafts(file: Self.file(in: folder)))
      desk2.current = shop
      desk2.apply(.cards(project: shop, ids: ["a"]))
      desk2.apply(.card(project: shop, item))
      #expect(desk2[draft: "a"].text == text)
      let again = Task.immediate { await desk2.send("a") }
      #expect(hub2.answers == [try #require(hub.answers.last)])
      hub2.refuse("gone")
      await again.value

      try hub.accept(answered(item))
      await sending.value
    }
  }

  @Test func `a reply after switching project settles its own project's draft`() async throws {
    let item = try card("a")
    load([item])
    desk[draft: "a"].text = "Yes"
    let sending = pressSend("a")
    desk.current = "blog"
    let other = try card("a") { $0.title = "Another card" }
    load([other], in: "blog")
    desk[draft: "a"].text = "Not sent"
    #expect(!desk.isSending("a"))
    try hub.accept(answered(item))
    await sending.value
    #expect(desk.needs == [other])
    #expect(desk[draft: "a"].text == "Not sent")
    #expect(desk.drafts[shop, "a"] == Draft())
  }

  @Test func `a failure after switching project is shown on its own card`() async throws {
    load([try card("a")])
    desk[draft: "a"].text = "Yes"
    let sending = pressSend("a")
    desk.current = "blog"
    hub.refuse("gone")
    await sending.value
    #expect(desk.errors.isEmpty)
    desk.current = shop
    #expect(desk.errors["a"] != nil)
  }

  @Test func `a failure goes with its card, and the others stay`() async throws {
    let items = [try card("a"), try card("b")]
    load(items, in: "blog")
    for project in ["blog", shop] {
      desk.current = project
      load(items, in: project)
      for id in ["a", "b"] {
        desk[draft: id].text = "Yes"
        _ = try await lose(id)
      }
    }
    load([items[1]])
    #expect(Set(desk.errors.keys) == ["b"])
    desk.current = "blog"
    #expect(Set(desk.errors.keys) == ["a", "b"])
  }

  // MARK: agreeing to close

  @Test func `agree closes the card, and its draft goes`() async throws {
    let item = try Fixtures.card("suggestion")
    load([item])
    desk[draft: item.id].text = "Hm"
    let closing = Task.immediate { await desk.agree(item.id) }
    guard case .resolve(item.id, .accept, _) = hub.requests.first?.action else {
      throw Unexpected()
    }
    let closed = change(item) {
      $0.status = .resolved
      $0.resolution = Resolution(state: .resolved)
    }
    try hub.accept(closed)
    await closing.value
    #expect(desk.resolved.map(\.id) == [item.id])
    #expect(desk[draft: item.id] == Draft())
  }

  @Test func `a card that closed as agreed did not fail, whatever the reply says`() async throws {
    let item = try Fixtures.card("suggestion")
    load([item])
    let closing = Task.immediate { await desk.agree(item.id) }
    desk.apply(
      .card(project: shop, try card(of: "brief", item.id, version: item.version + 1)))
    hub.refuse("gone")
    await closing.value
    #expect(desk.errors.isEmpty)
  }

  @Test func `keep open: a plain no, or the text as an answer`() async throws {
    let item = try Fixtures.card("suggestion")
    load([item])
    var keeping = Task.immediate { await desk.keepOpen(item.id) }
    guard case .resolve(item.id, .decline, _) = hub.requests.last?.action else {
      throw Unexpected()
    }
    hub.refuse("gone")
    await keeping.value

    desk[draft: item.id].text = "The footer is missing."
    keeping = Task.immediate { await desk.keepOpen(item.id) }
    #expect(hub.answers.map(\.text) == ["The footer is missing."])
    #expect(hub.answers.map(\.verdict) == [nil])
    hub.refuse("gone")
    await keeping.value
  }

  @Test func `keeping a card open leaves the pick and the Other text that were not sent`()
    async throws
  {
    var item = try card(of: "single_choice", "a")
    item.resolution = Resolution(state: .proposed, by: .agent)
    load([item])
    var draft = Answer.toggle("card", in: Draft(other: "Cash"), for: item)
    desk[draft: "a"] = draft
    for text in ["", "Not yet."] {
      desk[draft: "a"].text = text
      let keeping = Task.immediate { await desk.keepOpen("a") }
      item = change(item) { _ in }
      try hub.accept(item)
      await keeping.value
      #expect(desk[draft: "a"] == draft)
    }
    draft.text = "Now then."
    desk[draft: "a"] = draft
    let sending = pressSend("a")
    item = change(item) { _ in }
    try hub.accept(item)
    await sending.value
    draft.text = ""
    #expect(desk[draft: "a"] == draft)
  }

  @Test func `a second try to agree is the same one; to keep open is another`() async throws {
    let item = try Fixtures.card("suggestion")
    load([item])
    for press in [desk.agree, desk.agree, desk.keepOpen] {
      let closing = Task.immediate { await press(item.id) }
      hub.refuse("gone")
      await closing.value
    }
    let ids = hub.requests.compactMap {
      if case .resolve(_, _, let clientId) = $0.action { clientId } else { nil }
    }
    try #require(ids.count == 3)
    #expect(ids[0] == ids[1])
    #expect(ids[1] != ids[2])
  }

  @Test func `without a proposal from Claude there is nothing to agree to`() async throws {
    let brief = try card(of: "brief-open", "b") {
      $0.resolution = Resolution(state: .proposed, by: .agent)
    }
    let mine = try card("c") { $0.resolution = Resolution(state: .proposed, by: .human) }
    load([try card("a"), brief, mine])
    for id in ["a", "b", "c", "unknown"] {
      await unanswered { await desk.agree(id) }
      await unanswered { await desk.keepOpen(id) }
    }
    #expect(hub.requests.isEmpty)
  }

  // MARK: brief cards

  @Test func `a brief card on screen is asked for whole, once at a time`() async throws {
    // What a card in a result says about its session may be out of date.
    let whole = try card("a", version: 3) { $0.ownerGone = false }
    let brief = try card(of: "brief-open", "a", version: 3)
    load([brief])
    #expect(hub.requests.isEmpty)
    desk.onScreen.insert("a")
    desk.onScreen = []
    desk.onScreen = ["a"]
    desk.apply(.card(project: shop, brief))
    #expect(hub.cardsAsked == ["a"])

    hub.reply(String(decoding: try JSONEncoder().encode(whole), as: UTF8.self))
    try await until { desk.needs.first?.isBrief == false }
    var expected = whole
    expected.ownerGone = true
    #expect(desk.needs == [expected])

    desk.apply(.card(project: shop, brief))
    #expect(hub.cardsAsked == ["a", "a"])
  }

  @Test func `a whole card that comes too late is asked for again`() async throws {
    load([try card(of: "brief-open", "a", version: 3)])
    desk.onScreen = ["a"]
    desk.apply(.card(project: shop, try card(of: "brief-open", "a", version: 4)))
    hub.reply(String(decoding: try JSONEncoder().encode(card("a", version: 3)), as: UTF8.self))
    try await until { hub.cardsAsked.count == 2 }
    #expect(desk.working.map(\.isBrief) == [true])
  }

  /// Its reply names no project, and ids repeat across projects.
  @Test func `a whole card that comes after switching project is dropped`() async throws {
    load([try card(of: "brief-open", "a", version: 3)])
    desk.onScreen = ["a"]
    desk.current = "blog"
    let other = try card(of: "brief-open", "a", version: 3)
    load([other], in: "blog")
    hub.reply(String(decoding: try JSONEncoder().encode(card("a", version: 9)), as: UTF8.self))
    for _ in 0..<20 { await Task.yield() }
    #expect(desk.needs + desk.working == [other])
    // Also when the first project is shown again by then.
    desk.onScreen = ["a"]
    desk.current = shop
    desk.current = "blog"
    load([other], in: "blog")
    hub.reply(String(decoding: try JSONEncoder().encode(card("a", version: 9)), as: UTF8.self))
    for _ in 0..<20 { await Task.yield() }
    #expect(desk.needs + desk.working == [other])
  }

  @Test func `a card that can't be loaded says so, and is asked for when shown again`()
    async throws
  {
    load([try card(of: "brief-open", "a")])
    desk.onScreen = ["a"]
    hub.refuse("rate_limited")
    try await until { desk.errors["a"] != nil }
    #expect(hub.cardsAsked.count == 1)
    desk.onScreen = []
    desk.onScreen = ["a"]
    #expect(desk.errors["a"] == nil)
    #expect(hub.cardsAsked.count == 2)
  }

  @Test func `a card that can't be loaded is not asked for again because of another one`()
    async throws
  {
    load([try card(of: "brief-open", "a"), try card("b")])
    desk.onScreen = ["a"]
    hub.refuse("internal")
    try await until { desk.errors["a"] != nil }
    desk.onScreen.insert("b")
    desk.onScreen.remove("b")
    #expect(hub.cardsAsked == ["a"])
    #expect(desk.errors["a"] != nil)
  }

  @Test(arguments: ["gone", "internal", "rate_limited", "not_found"])
  func `a card that can't be loaded says that, and nothing about sending`(code: String)
    async throws
  {
    load([try card(of: "brief-open", "a")])
    desk.onScreen = ["a"]
    hub.refuse(code)
    try await until { desk.errors["a"] != nil }
    #expect(desk.errors["a"] == "This card couldn't be loaded.")
  }

  @Test func `a failed load is forgotten when the card comes, or all cards come afresh`()
    async throws
  {
    for comes in [
      HubEvent.card(project: shop, try card("a", version: 2)), .cards(project: shop, ids: ["a"]),
    ] {
      desk.current = nil
      desk.current = shop
      load([try card(of: "brief-open", "a")])
      desk.onScreen = ["a"]
      hub.refuse("internal")
      try await until { desk.errors["a"] != nil }
      desk.apply(comes)
      #expect(desk.errors.isEmpty)
    }
  }

  @Test func `a card asked for before the cards came afresh is asked for again`() async throws {
    let brief = try card(of: "brief-open", "a")
    load([brief])
    desk.onScreen = ["a"]
    load([brief])
    #expect(hub.cardsAsked.count == 1)
    hub.refuse("gone")
    try await until { hub.cardsAsked.count == 2 }
    #expect(desk.errors.isEmpty)
  }

  @Test func `a brief card keeps the draft and its picks, and sends nothing`() async throws {
    let item = try card(of: "multi_choice", "a") { $0.pinned = true }
    load([try card("b"), item])
    let draft = Answer.toggle("in", in: Draft(text: "Hm"), for: item)
    desk[draft: "a"] = draft
    desk.apply(
      .card(project: shop, try card(of: "brief-open", "a", version: 2) { $0.status = .needsHuman }))
    #expect(desk[draft: "a"] == draft)
    #expect(desk.needs.map(\.id) == ["a", "b"])  // a brief card doesn't say it is pinned
    await unanswered { await desk.send("a") }
    #expect(hub.requests.isEmpty)
  }

  // MARK: drafts of cards that leave

  @Test func `a resolved card's draft is removed, and none can be started`() throws {
    load([try card("a")])
    desk[draft: "a"].text = "Hm"
    desk.apply(.card(project: shop, try card(of: "brief", "a", version: 2)))
    #expect(desk[draft: "a"] == Draft())
    desk[draft: "a"].text = "typed as it closed"
    #expect(desk.drafts[shop, "a"] == Draft())
  }

  @Test func `drafts of cards that are gone are removed, but not those of other projects`()
    throws
  {
    load([try card("a"), try card("b")])
    desk[draft: "a"].text = "Hm"
    desk[draft: "b"].text = "Hm"
    desk.drafts["blog", "a"].text = "Hm"
    load([try card("b")])
    #expect(desk.drafts[shop, "a"] == Draft())
    #expect(desk.drafts[shop, "b"].text == "Hm")
    #expect(desk.drafts["blog", "a"].text == "Hm")
  }

  @Test func `a project whose cards can't be read keeps its drafts`() throws {
    load([try card("a")])
    desk[draft: "a"].text = "Hm"
    guard case .projects(var list) = try Fixtures.event("event-projects") else {
      throw Unexpected()
    }
    list[0].key = shop
    list[0].unreadable = true
    desk.apply(.projects(list))
    load([])
    #expect(desk.drafts[shop, "a"].text == "Hm")
  }

  // MARK: errors

  @Test func `every failure is told in words of its own, never the hub's`() async throws {
    load([try card("a")])
    let codes = [
      "not_found", "conflict", "invalid", "invalid_state", "rate_limited", "version", "internal",
      "gone", "unreadable", "too_long", "path_too_long", "a_later_one",
    ]
    var words: Set<String> = []
    for code in codes {
      desk[draft: "a"].text = "Try \(code)"
      let sending = pressSend("a")
      hub.refuse(code)
      await sending.value
      let error = try #require(desk.errors["a"])
      #expect(!error.contains("raw words"))
      #expect(!error.contains(code))
      words.insert(error)
    }
    #expect(words.count == codes.count)
  }
}
