import Foundation

/// Whether a message sent now reaches Claude now.
public enum Reach: Sendable {
  case live
  /// It waits until Claude has finished what it does now.
  case busy
  /// It is passed on, but nothing has shown yet that Claude sees it.
  case unconfirmed
  /// Claude would only see it when it next checks.
  case away
  /// No Claude session is open in this folder.
  case nobody

  init(_ session: LiveSession?) {
    self =
      switch (session?.delivery, session?.activity) {
      case (nil, _): .nobody
      case (.poll, _), (.other, _): .away
      case (_, .busy): .busy
      case (.channelLive, _): .live
      case (.channelUnconfirmed, _): .unconfirmed
      }
  }

  /// Why no message can be sent now.
  public var trouble: String? {
    switch self {
    case .live, .busy, .unconfirmed: nil
    case .away:
      "Live delivery is off in this Claude session, so it would not see a message until it next checks. Turn on live delivery (see the README)."
    case .nobody: "No Claude session is open in this folder. Start Claude here to message it."
    }
  }

  /// What the session is doing, in a few words.
  public var words: String {
    switch self {
    case .live: "Claude is listening"
    case .busy: "Claude is busy. It gets your message when it finishes."
    case .unconfirmed: "Claude is open. It may not see a message at once."
    case .away: "Claude isn’t listening"
    case .nobody: "No Claude session is open here"
    }
  }
}

/// Messages that belong to no card. The hub keeps them on a card of the kind
/// "prompt" for each session, which is never shown as a card.
extension Desk {
  /// A message, and whether the session it is from or for has ended.
  public struct Said: Equatable, Sendable {
    public var message: Message
    public var isGone: Bool

    /// How far a message of yours has got on its way to Claude.
    public var progress: String? {
      guard message.author == .human else { return nil }
      return switch message.delivery {
      case .delivered: "delivered"
      case .pending, .pushed:
        isGone
          ? "waiting: that session has ended"
          : message.delivery == .pushed ? "sent" : "waiting"
      case .other, nil: nil
      }
    }
  }

  // MARK: who gets them

  /// The Claude sessions open in this project's folder, the one active last first.
  public var recipients: [LiveSession] {
    projects.first { $0.key == partner }?.sessions ?? []
  }

  /// The Claude sessions open in the folder of a card's project.
  public func sessions(for id: String) -> [LiveSession] {
    project(of: id).flatMap { key in projects.first { $0.key == key }?.sessions } ?? []
  }

  /// The one you picked, while it is open, or the one active last.
  public var recipient: LiveSession? {
    recipients.first { $0.id == picked } ?? recipients.first
  }

  /// Picking the one active last means: whichever that is.
  public func pickRecipient(_ id: String) { picked = id == recipients.first?.id ? nil : id }

  public var reach: Reach { Reach(recipient) }

  /// Sessions have no names of their own, so they are counted as they started.
  public func name(of session: LiveSession) -> String {
    if recipients.count < 2 { return "Claude" }
    return "Session \(recipients.count { $0.startedAt < session.startedAt } + 1)"
  }

  /// What tells it from the others.
  public func line(about session: LiveSession) -> String {
    let started = Date(timeIntervalSince1970: Double(session.startedAt) / 1000)
      .formatted(date: .omitted, time: .shortened)
    return [
      session.id == recipients.first?.id ? "latest active" : nil, "started \(started)",
      session.delivery == .poll ? "no live delivery" : session.activity == .busy ? "busy now" : nil,
    ]
    .compactMap { $0 }.joined(separator: " · ")
  }

  // MARK: sending

  /// What you are writing to Claude in this project.
  public var message: String {
    get { partner.map { drafts[$0, Drafts.message].text } ?? "" }
    set { if let partner { drafts[partner, Drafts.message].text = newValue } }
  }

  /// The pictures you pasted beside it.
  public var messagePictures: [AttachmentRef] {
    partner.map { drafts[$0, Drafts.message].pictures } ?? []
  }

  public var hasMessagePictures: Bool { !messagePictures.isEmpty || adding(to: Drafts.message) > 0 }

  /// The message, where a card's id is asked for (`paste`).
  public nonisolated static var messageField: String { Drafts.message }

  public var isSendingMessage: Bool { isSending(Drafts.message) }
  public var messageError: String? { errors[Drafts.message] }

  public var canSendMessage: Bool {
    guard reach.trouble == nil, !isSendingMessage, let partner else { return false }
    return drafts[partner, Drafts.message].hasNote && adding(to: Drafts.message) == 0
  }

  public func sendMessage() async {
    guard canSendMessage, let recipient else { return }
    let text = message.trimmingCharacters(in: .whitespacesAndNewlines)
    // Always by its name: a second try must not go to another session.
    let pictures = messagePictures.map(\.id)
    let answer = ReplyInput(
      clientId: UUID().uuidString, text: text.isEmpty ? nil : text,
      attachments: pictures.isEmpty ? nil : pictures)
    await submit(Drafts.message, Attempt(answer: answer, session: recipient.id))
  }

  // MARK: what was said

  /// The ids of the cards that keep them.
  public var messageCards: [String] { prompts.map(\.id) }

  /// Yours and Claude's, in the order they were written.
  public var messages: [Said] {
    prompts.flatMap { card in
      card.thread.map { Said(message: $0, isGone: card.ownerGone) }
    }
    .sorted { $0.message.seq < $1.message.seq }
  }

  /// The cards Claude posted after each message of yours and before the next
  /// one, by the number of the last message of that stretch.
  public var newCards: [Int: [Item]] {
    let messages = messages.map(\.message)
    let starts = messages.indices.filter { messages[$0].author == .human }
    var found: [Int: [Item]] = [:]
    for (start, next) in zip(starts, starts.dropFirst().map(Optional.some) + [nil]) {
      let end = next.map { messages[$0].at } ?? .max
      let posted = (needs + working + resolved).filter {
        project(of: $0.id) == partner && ($0.createdAt ?? 0) >= messages[start].at && ($0.createdAt ?? 0) < end
      }
      if !posted.isEmpty { found[messages[(next ?? messages.endIndex) - 1].seq] = posted }
    }
    return found
  }

  private var lastReply: Int {
    prompts.flatMap(\.thread).filter { $0.author == .agent }.map(\.seq).max() ?? 0
  }

  public var hasNewReply: Bool { partner.map { lastReply > seen[$0, default: 0] } ?? false }

  /// You have the messages in front of you.
  public func sawReplies() {
    guard let partner, hasNewReply else { return }
    seen[partner] = lastReply
    onSeen(seen)
  }
}
