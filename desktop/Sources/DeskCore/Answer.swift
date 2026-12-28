import Foundation

/// What the human has entered on a card and not sent yet.
public struct Draft: Codable, Equatable, Sendable {
  /// Ids of the picked options; `Answer.other` stands for "Other".
  public var picks: [String]
  /// The text of "Other", kept also while that is not picked.
  public var other: String
  public var text: String
  /// Which options the picks were made from: the card's `optionsVersion` then.
  public var optionsVersion: Int?
  /// Approve or reject, on a suggestion.
  public var verdict: Verdict?
  /// Which card the pick was made on: the id of its first message then.
  public var revision: String?
  /// With a pick or a verdict: the last message (`seq`) the card had then.
  public var readUpTo: Int?
  /// Pasted beside the text. The hub has them already.
  public var pictures: [AttachmentRef]

  public init(
    picks: [String] = [], other: String = "", text: String = "", optionsVersion: Int? = nil,
    verdict: Verdict? = nil, revision: String? = nil, readUpTo: Int? = nil,
    pictures: [AttachmentRef] = []
  ) {
    self.picks = picks
    self.other = other
    self.text = text
    self.optionsVersion = optionsVersion
    self.verdict = verdict
    self.revision = revision
    self.readUpTo = readUpTo
    self.pictures = pictures
  }

  public var isEmpty: Bool {
    picks.isEmpty && other.isEmpty && text.isEmpty && verdict == nil && pictures.isEmpty
  }

  /// There is a note to send: words, or pictures without any.
  public var hasNote: Bool { !pictures.isEmpty || !text.allSatisfy(\.isWhitespace) }

  func hasSamePick(as draft: Draft) -> Bool { picks == draft.picks && verdict == draft.verdict }

  /// The texts and pictures stay.
  mutating func dropPick() {
    picks = []
    optionsVersion = nil
    verdict = nil
    revision = nil
    readUpTo = nil
  }

  /// The pick is still the one that `answer` was sent with.
  func hasPick(of answer: ReplyInput) -> Bool {
    let other = picks.contains(Answer.other) ? Answer.filled(self.other) : nil
    return picks.filter { $0 != Answer.other } == answer.choices ?? []
      && other == answer.other && verdict == answer.verdict
  }

  /// What is left once `answer` has arrived: whatever it did not say.
  func left(after answer: ReplyInput) -> Draft {
    var left = self
    if answer.text != nil && answer.text == Answer.filled(text) { left.text = "" }
    left.pictures.removeAll { answer.attachments?.contains($0.id) == true }
    if verdict == answer.verdict { left.verdict = nil }
    if answer.choices != nil || answer.other != nil {
      left.picks.removeAll { answer.choices?.contains($0) == true }
      // Also when both are nil: "Other" was picked and not filled in.
      if answer.other == Answer.filled(other) {
        left.picks.removeAll { $0 == Answer.other }
        left.other = ""
      }
    }
    if left.picks.isEmpty && left.verdict == nil { left.dropPick() }
    return left
  }
}

extension Draft {
  /// A draft from an older or later version of the app may lack a field, or have
  /// a verdict this one doesn't know: that must not cost the text.
  public init(from decoder: any Decoder) throws {
    let from = try decoder.container(keyedBy: CodingKeys.self)
    picks = try from.decodeIfPresent([String].self, forKey: .picks) ?? []
    other = try from.decodeIfPresent(String.self, forKey: .other) ?? ""
    text = try from.decodeIfPresent(String.self, forKey: .text) ?? ""
    optionsVersion = try from.decodeIfPresent(Int.self, forKey: .optionsVersion)
    verdict = try from.decodeIfPresent(Readable<Verdict>.self, forKey: .verdict)?.value
    revision = try from.decodeIfPresent(String.self, forKey: .revision)
    readUpTo = try from.decodeIfPresent(Int.self, forKey: .readUpTo)
    let saved = try from.decodeIfPresent(Readable<[AttachmentRef]>.self, forKey: .pictures)
    pictures = saved?.value ?? []
  }
}

extension Item {
  /// Claude asks to close the card: `Desk.agree` or `Desk.keepOpen` answers.
  public var proposesToClose: Bool { resolution.state == .proposed && resolution.by == .agent }

  /// How many there are to pick from, with "Other".
  public var optionCount: Int {
    kind == .suggestion ? 2 : (options?.count ?? 0) + (allowOther == true ? 1 : 0)
  }

  /// Another one means Claude posted the card again.
  fileprivate var revision: String? { thread.first?.id }

  /// Claude changed what the card says after message `seq`, in place. Compared
  /// with the last message then, not the last change: a cut card may lack that
  /// one, but always has its first and its last 20 messages.
  fileprivate func isRewritten(after seq: Int) -> Bool {
    thread.contains { message in
      message.seq > seq && message.author == .agent
        && message.changes?.contains { $0 != "priority" } == true
    }
  }

  /// False for everything on a brief card, which doesn't name its options.
  fileprivate func offers(_ option: String) -> Bool {
    option == Answer.other
      ? allowOther == true : options?.contains { $0.id == option } == true
  }
}

/// What can be answered on a card, as on the web page (Composer.tsx, Proposal.tsx).
public enum Answer {
  /// "Other" among the picks. Never the id of an option: those can't start with "_".
  public static let other = "__other"

  /// The draft without a pick that no longer fits, because Claude changed the
  /// card since; `optionsChanged` says so, until the human picks again.
  public static func current(_ draft: Draft, for item: Item) -> (
    draft: Draft, optionsChanged: Bool
  ) {
    guard !item.isBrief, !draft.picks.isEmpty || draft.verdict != nil else { return (draft, false) }
    var current = draft
    if (draft.optionsVersion ?? item.optionsVersion) != item.optionsVersion
      || (draft.revision ?? item.revision) != item.revision
      || draft.readUpTo.map(item.isRewritten) == true
    {
      current.dropPick()
    } else {
      current.picks.removeAll { !item.offers($0) }
    }
    return (current, current != draft)
  }

  /// A press on an option, or on `other`: picks it, or clears it if it was picked.
  public static func toggle(_ option: String, in draft: Draft, for item: Item) -> Draft {
    guard item.offers(option) else { return draft }
    var next = current(draft, for: item).draft
    if next.picks.contains(option) {
      next.picks.removeAll { $0 == option }
    } else if item.kind == .multiChoice {
      next.picks.append(option)
    } else {
      next.picks = [option]
    }
    next.optionsVersion = next.picks.isEmpty ? nil : item.optionsVersion
    next.revision = next.picks.isEmpty ? nil : item.revision
    next.readUpTo = next.picks.isEmpty ? nil : item.thread.last?.seq
    return next
  }

  /// A press on approve or reject of a suggestion.
  public static func toggle(_ verdict: Verdict, in draft: Draft, for item: Item) -> Draft {
    guard item.kind == .suggestion, !item.isBrief, verdict != .acknowledge else { return draft }
    var next = current(draft, for: item).draft
    next.verdict = next.verdict == verdict ? nil : verdict
    next.revision = next.verdict == nil ? nil : item.revision
    next.readUpTo = next.verdict == nil ? nil : item.thread.last?.seq
    return next
  }

  /// What Send sends; nil when there is nothing to send.
  public static func input(_ draft: Draft, for item: Item, clientId: String) -> ReplyInput? {
    guard !item.isBrief, item.status != .resolved else { return nil }
    let draft = current(draft, for: item).draft
    var input = ReplyInput(
      clientId: clientId, text: filled(draft.text), revision: item.revision,
      attachments: draft.pictures.isEmpty ? nil : draft.pictures.map(\.id))
    // A pick or "OK" from before must not answer the question whether to close.
    if item.proposesToClose { return draft.hasNote ? input : nil }

    switch item.kind {
    case .singleChoice, .multiChoice:
      let choices = draft.picks.filter { $0 != other }
      if !choices.isEmpty {
        input.choices = choices
        input.optionsVersion = draft.optionsVersion ?? item.optionsVersion
      }
      if draft.picks.contains(other) {
        input.other = filled(draft.other)
        // "Other" still has to be filled in: the note alone is not the answer.
        if input.other == nil && choices.isEmpty { return nil }
      }
    case .suggestion:
      if draft.verdict != .acknowledge { input.verdict = draft.verdict }
    case .result:
      input.verdict = .acknowledge
    case .question, .prompt, .other:
      break
    }
    if input.choices != nil || input.other != nil || input.verdict != nil {
      input.readUpTo = item.thread.last?.seq
    } else if !draft.hasNote {
      return nil
    }
    return input
  }

  /// What is picked and not sent yet, for where the options are hidden.
  public static func pickedWords(_ draft: Draft, on item: Item) -> String? {
    var words = (item.options ?? []).filter { draft.picks.contains($0.id) }.map(\.label)
    if draft.picks.contains(other) { words.append(filled(draft.other) ?? "Other") }
    if item.kind == .suggestion {
      words = draft.verdict == .approve ? ["Approve"] : draft.verdict == .reject ? ["Reject"] : []
    }
    return words.isEmpty ? nil : "Picked: " + words.joined(separator: ", ")
  }

  /// Without the space around it; nil when nothing is left.
  fileprivate static func filled(_ text: String) -> String? {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    return text.isEmpty ? nil : text
  }
}
