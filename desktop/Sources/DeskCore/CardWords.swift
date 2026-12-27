import Foundation

// What a card says about itself, in the web page's words.

extension Item {
  /// The human's own name for the card as typed, or Claude's title without its Markdown marks.
  public var shownTitle: String { humanTitle ?? plainWords(title) }

  public var kindName: String {
    switch kind {
    case .question: "Question"
    case .singleChoice: "Pick one"
    case .multiChoice: "Pick any"
    case .suggestion: "Suggestion"
    case .result: "Result"
    case .prompt: "From you"
    case .other: "Card"
    }
  }

  /// When Claude last changed the card, or when it was made. Nil while only its heading is here.
  public func timeWords(now: Date = .now) -> String? {
    agentAt.map { "Updated \(moment($0, now: now))" } ?? createdWords(now: now)
  }

  public func createdWords(now: Date = .now) -> String? {
    createdAt.map { "Created \(moment($0, now: now))" }
  }

  /// Where the card stands; empty when it simply waits for the human.
  public var standing: String {
    switch status {
    case .needsHuman: isNewFromClaude ? "New from Claude" : ""
    case .resolved: "Resolved"
    case .needsAgent where isUnseen: "Your answer waits"
    case .needsAgent:
      switch work?.state {
      case .onHold: "On hold"
      case .blocked: "Waits for another card"
      case .working, .other, nil: "Claude is working"
      }
    }
  }

  /// What `impact` is about.
  public var impactLabel: String { kind == .suggestion ? "If approved" : "After you answer" }

  /// Shown in the empty text field.
  public var fieldHint: String {
    if proposesToClose { return "Or reply…" }
    return kind == .question ? "Your answer…" : "Add a note…"
  }

  /// Your answer to the card's options, while they are still the ones you chose from.
  /// What Claude writes after that is about something else, so they needn't show again.
  public var settled: String? {
    guard
      let answer = thread.last(where: { $0.author == .human && $0.picked != nil }),
      let picked = answer.picked
    else { return nil }
    let asksAgain: Set<String>? =
      switch kind {
      case .singleChoice, .multiChoice: ["options", "allowOther"]
      case .suggestion: nil  // Whatever it says is what you approved.
      default: []
      }
    if asksAgain?.isEmpty == true { return nil }
    let isChanged = thread.contains { message in
      message.seq > answer.seq && message.author == .agent
        && message.changes?.contains { asksAgain?.contains($0) ?? ($0 != "priority") } == true
    }
    if isChanged { return nil }
    return switch answer.verdict {
    case .approve: "You approved this"
    case .reject: "You rejected this"
    default: "You picked: \(picked)"
    }
  }

  /// Why an answer you give now will not reach Claude at once, when that is known.
  /// For one you gave, see `answerStatus`.
  public func waitNote(_ session: SessionInfo?) -> String? {
    if status == .resolved || !ownerGone && session?.ended != true { return nil }
    let closed = "The window that asked is closed."
    if status == .needsAgent { return closed }
    return session?.ended == true
      ? "\(closed) Your answer waits until you open Claude in this folder and send it there."
      : "\(closed) After you answer, you can send it to the open one."
  }
}

extension Message {
  /// Claude changed what the card says with this message.
  private var hasRewritten: Bool { changes?.contains { $0 != "priority" } == true }

  /// What the human chose: "Approved", or the options' names.
  public var picked: String? {
    let verdict =
      switch verdict {
      case .approve: "Approved"
      case .reject: "Rejected"
      case .acknowledge: "OK"
      case nil: String?.none
      }
    let picks =
      [verdict].compactMap { $0 } + (choices ?? []).map(\.label) + [other].compactMap { $0 }
    return picks.isEmpty ? nil : picks.joined(separator: ", ")
  }

  /// What happened to the card with this message, if it is more than words.
  public var happening: String? {
    switch (author, event) {
    case (.agent, .propose): "Claude proposed to close this"
    case (.agent, .accept): "Claude agreed that this is done"
    case (.agent, .decline): "Claude does not think this is done yet"
    case (.agent, .reopen): "Claude opened this again"
    case (.agent, .summary): "Summary by Claude"
    case (.agent, _) where hasRewritten && text?.isEmpty != false: "Claude changed this card"
    case (.human, .propose): "You marked this as done"
    case (.human, .accept): "You agreed that this is done"
    case (.human, .decline): "You kept this open"
    case (.human, .reopen): "You opened this again"
    case (.human, .summarizeRequest): "You asked for a summary"
    case (_, .post), (_, .reply), (_, .other), (.human, .summary), (.agent, .summarizeRequest): nil
    }
  }
}

/// One line of Markdown as plain words, for where marks can't be drawn.
func plainWords(_ markdown: String) -> String {
  let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnly)
  let read = try? AttributedString(markdown: markdown, options: options)
  let words = read.map { String($0.characters) } ?? markdown
  let line = words.split(whereSeparator: \.isWhitespace).joined(separator: " ")
  return line.isEmpty ? markdown : line
}

/// The time, and the day too unless it is today.
private func moment(_ at: Int, now: Date) -> String {
  let date = Date(timeIntervalSince1970: Double(at) / 1000)
  let time = date.formatted(date: .omitted, time: .shortened)
  if Calendar.current.isDate(date, inSameDayAs: now) { return time }
  return "\(date.formatted(.dateTime.day().month(.abbreviated))), \(time)"
}
