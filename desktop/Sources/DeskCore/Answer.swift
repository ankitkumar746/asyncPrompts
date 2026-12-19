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

  public init(
    picks: [String] = [], other: String = "", text: String = "", optionsVersion: Int? = nil,
    verdict: Verdict? = nil, revision: String? = nil
  ) {
    self.picks = picks
    self.other = other
    self.text = text
    self.optionsVersion = optionsVersion
    self.verdict = verdict
    self.revision = revision
  }

  public var isEmpty: Bool { picks.isEmpty && other.isEmpty && text.isEmpty && verdict == nil }

  func hasSamePick(as draft: Draft) -> Bool { picks == draft.picks && verdict == draft.verdict }

  /// The texts stay.
  mutating func dropPick() {
    picks = []
    optionsVersion = nil
    verdict = nil
    revision = nil
  }

  /// What is left once `sent` has arrived: whatever was changed after it was sent.
  func left(after sent: Draft) -> Draft {
    var left = self
    if hasSamePick(as: sent) && other == sent.other {
      left.dropPick()
      left.other = ""
    }
    if text == sent.text { left.text = "" }
    return left
  }
}

extension Item {
  /// Claude asks to close the card: `Desk.agree` or `Desk.keepOpen` answers.
  public var proposesToClose: Bool { resolution.state == .proposed && resolution.by == .agent }

  /// Another one means Claude posted the card again.
  fileprivate var revision: String? { thread.first?.id }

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
    return next
  }

  /// A press on approve or reject of a suggestion.
  public static func toggle(_ verdict: Verdict, in draft: Draft, for item: Item) -> Draft {
    guard item.kind == .suggestion, !item.isBrief, verdict != .acknowledge else { return draft }
    var next = current(draft, for: item).draft
    next.verdict = next.verdict == verdict ? nil : verdict
    next.revision = next.verdict == nil ? nil : item.revision
    return next
  }

  /// What Send sends; nil when there is nothing to send.
  public static func input(_ draft: Draft, for item: Item, clientId: String) -> ReplyInput? {
    guard !item.isBrief, item.status != .resolved else { return nil }
    let draft = current(draft, for: item).draft
    var input = ReplyInput(clientId: clientId, text: filled(draft.text), revision: item.revision)
    // A pick or "OK" from before must not answer the question whether to close.
    if item.proposesToClose { return input.text == nil ? nil : input }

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
    let isEmpty =
      input.text == nil && input.choices == nil && input.other == nil && input.verdict == nil
    return isEmpty ? nil : input
  }

  /// Without the space around it; nil when nothing is left.
  private static func filled(_ text: String) -> String? {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    return text.isEmpty ? nil : text
  }
}
