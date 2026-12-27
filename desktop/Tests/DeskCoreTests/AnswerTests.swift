import Testing

@testable import DeskCore

@Suite struct AnswerTests {
  // Payment: card, bank or Other. Countries: in, de or Other.
  private let one: Item
  private let several: Item
  private let question: Item
  private let result: Item
  private let suggestion: Item

  init() throws {
    one = try Fixtures.card("single_choice")
    several = try Fixtures.card("multi_choice")
    question = try Fixtures.card("question")
    result = try Fixtures.card("result")
    suggestion = try Fixtures.openSuggestion()
  }

  private func input(_ draft: Draft, _ item: Item) -> ReplyInput? {
    Answer.input(draft, for: item, clientId: "c")
  }

  // MARK: what is sent

  @Test func `a question needs text`() {
    #expect(input(Draft(), question) == nil)
    #expect(input(Draft(text: " \n"), question) == nil)
    #expect(
      input(Draft(text: " Corner\n"), question)
        == ReplyInput(clientId: "c", text: "Corner", revision: "m1"))
  }

  @Test func `a picture alone answers a question, and says no to closing`() throws {
    let sent = ReplyInput(clientId: "c", revision: "m1", attachments: ["p1", "p2"])
    let draft = Draft(pictures: [.test("p1"), .test("p2")])
    #expect(input(draft, question) == sent)
    var closing = try Fixtures.openSuggestion()
    closing.resolution = Resolution(state: .proposed, by: .agent)
    #expect(input(draft, closing)?.attachments == ["p1", "p2"])
  }

  @Test func `a pasted picture is something you have not sent, and stays when the options change`() {
    var draft = Draft(pictures: [.test("p1")])
    #expect(!draft.isEmpty)
    draft.dropPick()
    #expect(draft.pictures.map(\.id) == ["p1"])
  }

  @Test func `of the pictures only those that were sent leave`() {
    let draft = Draft(text: "Here", pictures: [.test("p1"), .test("p2")])
    let left = draft.left(after: ReplyInput(clientId: "c", text: "Here", attachments: ["p1"]))
    #expect(left == Draft(pictures: [.test("p2")]))
  }

  @Test func `picks go with the version of the options and of the card`() {
    var draft = Answer.toggle("card", in: Draft(), for: one)
    draft.text = "For now."
    #expect(
      input(draft, one)
        == ReplyInput(
          clientId: "c", text: "For now.", choices: ["card"], optionsVersion: 1, revision: "m2",
          readUpTo: one.thread.last?.seq))
  }

  @Test func `a choice with only a note sends the note`() {
    #expect(
      input(Draft(text: "Neither."), one)
        == ReplyInput(clientId: "c", text: "Neither.", revision: "m2"))
    #expect(input(Draft(), one) == nil)
  }

  @Test func `Other without text sends nothing, not even the note`() {
    var draft = Answer.toggle(Answer.other, in: Draft(text: "A note."), for: one)
    draft.other = "  "
    #expect(input(draft, one) == nil)
    draft.other = " Cash "
    #expect(
      input(draft, one)
        == ReplyInput(
          clientId: "c", text: "A note.", other: "Cash", revision: "m2",
          readUpTo: one.thread.last?.seq))
  }

  @Test func `picks go without an Other that is not filled in`() {
    var draft = Answer.toggle("in", in: Draft(), for: several)
    draft = Answer.toggle(Answer.other, in: draft, for: several)
    #expect(
      input(draft, several)
        == ReplyInput(
          clientId: "c", choices: ["in"], optionsVersion: 1, revision: "m3",
          readUpTo: several.thread.last?.seq))
  }

  @Test func `the text of an Other that is not picked stays here`() {
    let draft = Answer.toggle("card", in: Draft(other: "Cash"), for: one)
    #expect(input(draft, one)?.other == nil)
  }

  @Test func `a suggestion with nothing picked sends only the comment`() {
    #expect(input(Draft(), suggestion) == nil)
    #expect(
      input(Draft(text: "No, don't."), suggestion)
        == ReplyInput(clientId: "c", text: "No, don't.", revision: "m4"))
    let draft = Answer.toggle(.reject, in: Draft(text: "Too much."), for: suggestion)
    #expect(
      input(draft, suggestion)
        == ReplyInput(
          clientId: "c", text: "Too much.", verdict: .reject, revision: "m4",
          readUpTo: suggestion.thread.last?.seq))
  }

  @Test func `a result sends that it was read, with the comment if there is one`() {
    #expect(
      input(Draft(), result)
        == ReplyInput(
          clientId: "c", verdict: .acknowledge, revision: "m5", readUpTo: result.thread.last?.seq))
    #expect(input(Draft(text: "Nice."), result)?.text == "Nice.")
  }

  @Test func `while Claude proposes to close a card only text is sent`() {
    var proposed = result
    proposed.resolution = Resolution(state: .proposed, by: .agent)
    #expect(input(Draft(), proposed) == nil)
    #expect(
      input(Draft(text: "Not yet."), proposed)
        == ReplyInput(clientId: "c", text: "Not yet.", revision: "m5"))
  }

  @Test func `nothing is sent from a brief or a resolved card`() throws {
    #expect(input(Draft(text: "Hello"), try Fixtures.card("brief-open")) == nil)
    var closed = result
    closed.status = .resolved
    #expect(input(Draft(text: "Hello"), closed) == nil)
  }

  // MARK: picking

  @Test func `pick one: another pick replaces it, a second press clears it`() {
    var draft = Answer.toggle("card", in: Draft(text: "Hm"), for: one)
    #expect(draft.picks == ["card"])
    #expect(draft.optionsVersion == 1)
    draft = Answer.toggle(Answer.other, in: draft, for: one)
    #expect(draft.picks == [Answer.other])
    #expect(Answer.toggle(Answer.other, in: draft, for: one) == Draft(text: "Hm"))
  }

  @Test func `pick several: a press adds, a second one removes`() {
    var draft = Answer.toggle("de", in: Draft(), for: several)
    draft = Answer.toggle("in", in: draft, for: several)
    #expect(draft.picks == ["de", "in"])
    #expect(Answer.toggle("de", in: draft, for: several).picks == ["in"])
  }

  @Test func `approve or reject: one of them, and a second press clears it`() {
    var draft = Answer.toggle(.approve, in: Draft(), for: suggestion)
    draft = Answer.toggle(.reject, in: draft, for: suggestion)
    #expect(draft.verdict == .reject)
    #expect(Answer.toggle(.reject, in: draft, for: suggestion) == Draft())
  }

  @Test func `what a card does not offer can't be picked`() throws {
    #expect(Answer.toggle("gold", in: Draft(), for: one) == Draft())
    #expect(Answer.toggle("card", in: Draft(), for: question) == Draft())
    #expect(Answer.toggle(.approve, in: Draft(), for: result) == Draft())
    #expect(Answer.toggle(.acknowledge, in: Draft(), for: suggestion) == Draft())
    #expect(Answer.toggle("in", in: Draft(), for: try Fixtures.card("brief-open")) == Draft())
    var strict = one
    strict.allowOther = false
    #expect(Answer.toggle(Answer.other, in: Draft(), for: strict) == Draft())
  }

  // MARK: cards that change after the pick

  @Test func `options changed after the pick: picks dropped, text kept`() {
    var draft = Answer.toggle("card", in: Draft(other: "Cash", text: "Hm"), for: one)
    #expect(Answer.current(draft, for: one) == (draft, false))

    var changed = one
    changed.optionsVersion = 2
    let now = Answer.current(draft, for: changed)
    #expect(now == (Draft(other: "Cash", text: "Hm"), true))
    #expect(input(draft, changed)?.choices == nil)

    draft = Answer.toggle("bank", in: draft, for: changed)
    #expect(Answer.current(draft, for: changed) == (draft, false))
    #expect(draft.picks == ["bank"])
  }

  @Test func `a card posted again drops a pick made on the one before`() {
    let approved = Answer.toggle(.approve, in: Draft(text: "Hm"), for: suggestion)
    var again = suggestion
    again.thread[0].id = "m40"
    #expect(Answer.current(approved, for: again) == (Draft(text: "Hm"), true))
    #expect(input(approved, again)?.verdict == nil)
  }

  /// The suggestion after a reply from Claude, which may change the card too.
  private func replied(_ seq: Int, changes: [String]?, to item: Item? = nil) -> Item {
    var item = item ?? suggestion
    item.version += 1
    item.thread.append(
      Message(id: "m\(seq)", seq: seq, author: .agent, event: .reply, at: 1, changes: changes))
    return item
  }

  @Test func `a suggestion Claude rewrote drops the approval of what it said before`() {
    let approved = Answer.toggle(.approve, in: Draft(text: "Hm"), for: suggestion)
    let rewritten = replied(20, changes: ["title", "body"])
    let now = Answer.current(approved, for: rewritten)
    #expect(now.draft.verdict == nil)
    #expect(now.draft.text == "Hm")
    #expect(now.optionsChanged)
    #expect(input(approved, rewritten)?.verdict == nil)

    let again = Answer.toggle(.approve, in: approved, for: rewritten)
    #expect(Answer.current(again, for: rewritten) == (again, false))
    #expect(
      Answer.current(again, for: replied(21, changes: ["body"], to: rewritten)).optionsChanged)
  }

  @Test func `a choice whose text Claude changed drops the picks made before`() {
    let picked = Answer.toggle("card", in: Draft(text: "Hm"), for: one)
    let rewritten = replied(20, changes: ["background"], to: one)
    let now = Answer.current(picked, for: rewritten)
    #expect(now == (Draft(text: "Hm"), true))
    #expect(input(picked, rewritten)?.choices == nil)
    #expect(Answer.current(picked, for: replied(20, changes: nil, to: one)) == (picked, false))

    let again = Answer.toggle("card", in: picked, for: rewritten)
    #expect(Answer.current(again, for: rewritten) == (again, false))
  }

  @Test func `a reply that does not change what the card says keeps the approval`() {
    let approved = Answer.toggle(.approve, in: Draft(), for: suggestion)
    for changes in [nil, [], ["priority"]] {
      let now = Answer.current(approved, for: replied(20, changes: changes))
      #expect(now == (approved, false))
    }
  }

  @Test func `a brief or a cut card does not drop an approval`() throws {
    let rewritten = replied(20, changes: ["body"])
    let long = replied(22, changes: nil, to: replied(21, changes: nil, to: rewritten))
    var cut = long
    cut.isCut = true
    cut.thread.remove(at: 1)  // the message that changed the card
    for (picked, now) in [(long, cut), (cut, long)] {
      let approved = Answer.toggle(.approve, in: Draft(), for: picked)
      #expect(Answer.current(approved, for: now) == (approved, false))
    }
    let approved = Answer.toggle(.approve, in: Draft(), for: suggestion)
    #expect(Answer.current(approved, for: try Fixtures.card("brief-open")) == (approved, false))
  }

  @Test func `a choice posted again drops the picks made on the one before`() {
    let draft = Answer.toggle("card", in: Draft(), for: one)
    var again = one
    again.thread[0].id = "m40"
    #expect(Answer.current(draft, for: again) == (Draft(), true))
  }

  @Test func `a press after the options changed does not bring the old picks back`() {
    let draft = Answer.toggle("in", in: Draft(), for: several)
    var changed = several
    changed.optionsVersion = 2
    #expect(Answer.toggle("de", in: draft, for: changed).picks == ["de"])
  }

  @Test func `Other is dropped when the card no longer takes it`() {
    var draft = Answer.toggle("in", in: Draft(), for: several)
    draft = Answer.toggle(Answer.other, in: draft, for: several)
    var strict = several
    strict.allowOther = false
    let now = Answer.current(draft, for: strict)
    #expect(now.draft.picks == ["in"])
    #expect(now.optionsChanged)
  }

  @Test func `a brief card never makes picks look out of date`() throws {
    let draft = Answer.toggle("in", in: Draft(), for: several)
    #expect(Answer.current(draft, for: try Fixtures.card("brief-open")) == (draft, false))
  }
}
