import Foundation
import Testing

@testable import DeskCore

/// How far your answer has got, and what you can do about it.
@MainActor @Suite(.timeLimit(.minutes(1))) struct AnswerStatusTests {
  private let asker = "claude"

  private func open(
    _ id: String, _ activity: Activity = .idle, _ delivery: DeliveryHealth = .channelLive
  ) -> LiveSession {
    LiveSession(id: id, startedAt: 1, lastActiveAt: 2, delivery: delivery, activity: activity)
  }
  /// A card you answered, and Claude has not said anything since.
  private func answered(
    _ delivery: Message.Delivery, _ change: (inout Item) -> Void = { _ in }
  ) throws -> Item {
    try TestDesk.fresh("a") {
      $0.owner = asker
      $0.ownerGone = false
      $0.status = .needsAgent
      $0.work = nil
      $0.thread.append(
        Message(
          id: "m9", seq: 9, author: .human, event: .reply, at: 9, text: "Yes", delivery: delivery))
      change(&$0)
    }
  }

  // MARK: what it says

  @Test func `an answer held while Claude is busy waits, and can be delivered now`() throws {
    let status = try #require(try answered(.pending).answerStatus([open(asker, .busy)]))
    #expect(status.step == .waiting)
    #expect(status.title == "Waiting")
    #expect(status.words == "Claude is busy. It gets this when it finishes.")
    #expect(status.help == .deliverNow)
  }

  @Test func `only the session that asked counts as busy`() throws {
    let status = try answered(.pending).answerStatus([open("other", .busy), open(asker)])
    #expect(status?.step == .sent)
    #expect(status?.help == nil)
  }

  @Test func `an answer passed on but not yet seen is sent`() throws {
    let status = try #require(
      try answered(.pushed).answerStatus([open(asker, .busy, .channelUnconfirmed)]))
    #expect(status.step == .sent)
    #expect(status.title == "Sent")
    #expect(status.help == nil)
  }

  @Test func `without live delivery it says what to tell Claude`() throws {
    let status = try answered(.pending).answerStatus([open(asker, .idle, .poll)])
    #expect(status?.step == .sent)
    #expect(status?.words.contains("check asyncPrompts") == true)
  }

  @Test func `an answer Claude has is delivered`() throws {
    let status = try #require(try answered(.delivered).answerStatus([open(asker, .busy)]))
    #expect(status.step == .delivered)
    #expect(status.title == "Delivered")
    #expect(status.words == "Claude has your answer.")
    #expect(status.help == nil)
  }

  @Test func `when the window that asked is closed it can go to the open one`() throws {
    // Also one that was passed on to the closed window, and maybe never seen there.
    for delivery in [Message.Delivery.pending, .pushed] {
      let item = try answered(delivery) { $0.ownerGone = true }
      let one = try #require(item.answerStatus([open("other")]))
      #expect(one.step == .waiting)
      #expect(one.title == "The window that asked is closed")
      #expect(one.words == "Another one is open in this folder.")
      #expect(one.help == .handOver)
      #expect(one.help?.label == "Send to open window")

      let two = try #require(item.answerStatus([open("other"), open("third")]))
      #expect(two.words == "Others are open in this folder. It goes to the one used last.")

      let none = try #require(item.answerStatus([]))
      #expect(none.step == .waiting)
      #expect(none.help == nil)
      #expect(none.words == "Open Claude in this folder, then send it from here.")
    }
  }

  @Test func `an answer the closed window had is not said to be with Claude`() throws {
    let status = try answered(.delivered) { $0.ownerGone = true }.answerStatus([open("other")])
    #expect(status?.words == "The window that got your answer is closed.")
    #expect(status?.help == nil)
  }

  @Test func `says nothing once Claude has written, or the card waits for you`() throws {
    let sessions = [open(asker, .busy)]
    let replied = try answered(.delivered) {
      $0.thread.append(Message(id: "m10", seq: 10, author: .agent, event: .reply, at: 10))
    }
    #expect(replied.answerStatus(sessions) == nil)
    #expect(try answered(.pending) { $0.status = .needsHuman }.answerStatus(sessions) == nil)
    #expect(try answered(.pending) { $0.status = .resolved }.answerStatus(sessions) == nil)
  }

  @Test func `a summary Claude wrote says nothing about your answer`() throws {
    let item = try answered(.pending) {
      $0.thread.append(Message(id: "m10", seq: 10, author: .agent, event: .summary, at: 10))
    }
    #expect(item.answerStatus([open(asker, .busy)])?.help == .deliverNow)
  }

  @Test func `a closed card says that your answer waits, not that Claude works on it`() throws {
    #expect(try answered(.pending).standing == "Your answer waits")
    #expect(try answered(.pushed) { $0.ownerGone = true }.standing == "Your answer waits")
    #expect(try answered(.pushed).standing == "Claude is working")
    #expect(try answered(.delivered).standing == "Claude is working")
  }

  // MARK: what it does

  private func desk(
    _ item: Item, telling answer: @escaping (DeskAction) throws -> String
  ) throws -> TestDesk {
    let test = try TestDesk()
    test.desk.current = TestDesk.project
    for event in TestDesk.events([item]) { test.desk.apply(event) }
    test.hub.answer = answer
    return test
  }

  @Test func `delivering now asks the hub, and an empty reply is no error`() async throws {
    let test = try desk(try answered(.pending)) { _ in "{}" }
    await test.desk.help("a", .deliverNow)
    #expect(test.hub.asked == [.deliverNow])
    #expect(test.desk.errors["a"] == nil)
  }

  @Test func `handing over shows the card the hub answers with`() async throws {
    let item = try answered(.pending) { $0.ownerGone = true }
    let test = try desk(item) { _ in
      var taken = item
      taken.version += 1
      taken.owner = "other"
      taken.ownerGone = false
      return #"{"item":\#(String(decoding: try JSONEncoder().encode(taken), as: UTF8.self))}"#
    }
    await test.desk.help("a", .handOver)
    #expect(test.hub.asked == [.handOver(item: "a")])
    #expect(test.desk.working.map(\.owner) == ["other"])
  }

  @Test func `a hub that can't says so on the card`() async throws {
    let test = try desk(try answered(.pending)) { _ in throw HubError(code: "invalid", message: "") }
    await test.desk.help("a", .handOver)
    #expect(test.desk.errors["a"] == TabStatus(hub: .hubTooOld).note)
    test.hub.answer = { _ in throw HubError(code: "invalid_state", message: "No window is open.") }
    await test.desk.help("a", .handOver)
    #expect(test.desk.errors["a"] == HubError(code: "invalid_state", message: "No window is open.").inPlainWords)
  }
}
