/// How far your last answer on a card has got on its way to Claude, and what you can
/// do about it. Nothing is ever sent on by itself.
public struct AnswerStatus: Equatable, Sendable {
  public enum Step: Sendable {
    /// Claude does not have it, and won't get it by itself soon.
    case waiting
    /// It is on its way, but nothing shows yet that Claude has seen it.
    case sent
    case delivered
  }
  public enum Help: Sendable {
    /// Push it although Claude is busy.
    case deliverNow
    /// Give the card to a session that is open.
    case handOver

    public var label: String { self == .handOver ? "Send to open window" : "Deliver now" }
    /// What it is for, or what may come of it.
    public var hint: String {
      self == .handOver
        ? "Gives this card and your answer to the Claude window open in this folder"
        : "For when you stopped Claude (Esc) or it looks stuck. It may ask you to confirm in the terminal."
    }
  }
  public var step: Step
  public var title: String
  public var words: String
  public var help: Help?
}

extension Item {
  /// Nil when you haven't answered, or Claude has written since. `open`: the sessions
  /// open in the card's folder.
  public func answerStatus(_ open: [LiveSession]) -> AnswerStatus? {
    guard status == .needsAgent, let last = lastSaid, last.author == .human,
      let delivery = last.delivery, delivery != .other
    else { return nil }
    if delivery == .delivered {
      return AnswerStatus(
        step: .delivered, title: "Delivered",
        words: ownerGone ? "The window that got your answer is closed." : "Claude has your answer.")
    }
    if ownerGone {
      let words =
        switch open.count {
        case 0: "Open Claude in this folder, then send it from here."
        case 1: "Another one is open in this folder."
        default: "Others are open in this folder. It goes to the one used last."
        }
      return AnswerStatus(
        step: .waiting, title: "The window that asked is closed", words: words,
        help: open.isEmpty ? nil : .handOver)
    }
    let reach = Reach(open.first { $0.id == owner })
    if reach == .busy, delivery == .pending {
      return AnswerStatus(
        step: .waiting, title: "Waiting", words: "Claude is busy. It gets this when it finishes.",
        help: .deliverNow)
    }
    return AnswerStatus(
      step: .sent, title: "Sent",
      words: reach == .live
        ? "Claude hasn’t seen it yet."
        : "Claude hasn’t seen it yet. If it has gone quiet, tell it: check asyncPrompts.")
  }

  /// Your last answer has not even been passed on, or only to a session that is gone.
  var isUnseen: Bool {
    guard let last = lastSaid, last.author == .human else { return false }
    return last.delivery == .pending || ownerGone && last.delivery == .pushed
  }

  /// The last message that says whose turn it is: not a summary, nor the request for
  /// one that Claude has written.
  private var lastSaid: Message? {
    let summary = thread.last { $0.event == .summary }?.seq ?? 0
    return thread.last {
      $0.event != .summary && !($0.event == .summarizeRequest && $0.seq < summary)
    }
  }
}
