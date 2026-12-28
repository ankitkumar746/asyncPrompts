import DeskCore
import SwiftUI

/// What a card says, and where it is answered: the options, the text field and the
/// buttons. A closed card has only the text, in the same view, so it stays where you
/// read it when the card is closed.
struct AnswerArea: View {
  let desk: Desk
  let item: Item
  let style: CardBody.Style
  @Environment(WindowParts.self) private var window
  @Environment(\.isPicture) private var isPicture
  private let rule = State(initialValue: Rule())
  /// Each asks for the cursor.
  private let calls = State(initialValue: [Field: Int]())

  private enum Field: String { case other, note }
  /// Not shown, so a change draws nothing again.
  private final class Rule {
    var press = PressRule()
    /// The field with the cursor.
    var field: Field?
  }
  private enum Buttons { case send, keepOpen, agree }

  private var board: Board { window.board }
  /// Words or pictures, also those still on their way.
  private var hasNote: Bool { desk[draft: item.id].hasNote || isAdding }
  private var isAdding: Bool { desk.adding(to: item.id) > 0 }

  var body: some View {
    let (draft, optionsChanged) = Answer.current(desk[draft: item.id], for: item)
    Group {
      switch style {
      case .beside: beside(draft, optionsChanged: optionsChanged)
      case .under(let room): under(draft, optionsChanged: optionsChanged, room: room)
      case .listed, .front: below(draft, optionsChanged: optionsChanged)
      }
    }
    // Resolved by someone else, or scrolled away: the cursor went with it.
    .onDisappear { if !isPicture { board.leave(item.id) } }
  }

  /// The answer below the text, as on a small card.
  private func below(_ draft: Draft, optionsChanged: Bool) -> some View {
    let isOpen = item.status != .resolved
    let isLong = CardText.isLong(item, in: window)
    return FitColumn {
      if style == .listed {
        // Beside the text, not in it, so a long text can't hide the options.
        Scroller(
          most: CardText.most, isFull: isLong, onScroll: { board.reads(item.id, $0) },
          keeper: window.keeper(of: item.id, .list), card: item.id
        ) {
          CardText(item: item)
        }
        .padding(.bottom, isOpen ? 12 : 0)
        if isOpen { choices(draft).padding(.bottom, 12) }
      } else {
        ScrollViewReader { text in
          Scroller(
            isFull: isLong, onScroll: { board.reads(item.id, $0) },
            keeper: window.keeper(of: item.id, board.big?.id == item.id ? .big : .stack),
            card: item.id
          ) {
            VStack(alignment: .leading, spacing: 12) {
              CardText(item: item)
              if isOpen { choices(draft) }
            }
          }
          .spot(.bigText, in: window)
          .onChange(of: window.pickedByKey) { window.pickedByKey.map { text.scrollTo($0) } }
        }
        .padding(.bottom, isOpen ? 12 : 0).givesWay()
      }
      if !isOpen, desk.errors[item.id] != nil {
        Loading(desk: desk, item: item).padding(.top, 12)
      }
      if isOpen, isPicture || window.built == .all { foot(draft, optionsChanged: optionsChanged) }
    }
  }

  private func choices(_ draft: Draft) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      if item.proposesToClose {
        proposal
      } else if let settled = item.settled, !board.showsOptions(item) {
        SettledRow(words: settled) { board.changeAnswer(item.id) }
      } else {
        options(draft)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func foot(_ draft: Draft, optionsChanged: Bool) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      status
      troubles(optionsChanged: optionsChanged)
      HStack(alignment: .bottom, spacing: 10) {
        note(draft)
        buttonRow
      }
      .padding(.top, 5)
      waiting
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  /// Beside the text of a big card there is room for a longer note, and the buttons
  /// stay at the bottom.
  private func beside(_ draft: Draft, optionsChanged: Bool) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      FitColumn {
        ScrollViewReader { options in
          Scroller { choices(draft) }
            .onChange(of: window.pickedByKey) { window.pickedByKey.map { options.scrollTo($0) } }
        }
        .givesWay()
        VStack(alignment: .leading, spacing: 12) {
          status
          note(draft)
          troubles(optionsChanged: optionsChanged)
        }
        .padding(.top, 14)
      }
      .frame(maxHeight: .infinity, alignment: .top)
      waiting
      buttonRow
    }
  }

  /// Below the text of a big card. You can put the options out of the way to read it;
  /// the note and the buttons are always there.
  private func under(_ draft: Draft, optionsChanged: Bool, room: CGFloat) -> some View {
    let picks = !item.proposesToClose && item.optionCount > 0 && board.showsOptions(item)
    let isHidden = picks && board.hidesOptions(item)
    return FitColumn(room: room) {
      if picks { OptionsFold(item: item, draft: draft, isHidden: isHidden).padding(.bottom, 10) }
      if !isHidden, picks || item.proposesToClose || item.settled != nil {
        ScrollViewReader { options in
          Scroller { choices(draft) }
            .onChange(of: window.pickedByKey, initial: true) {
              window.pickedByKey.map { options.scrollTo($0) }
            }
        }
        .padding(.bottom, 10).givesWay()
      }
      foot(draft, optionsChanged: optionsChanged)
    }
  }

  @ViewBuilder private func troubles(optionsChanged: Bool) -> some View {
    if optionsChanged {
      Trouble(words: "Claude changed this card since you picked. Check it and pick again.")
    }
    if let trouble = desk.errors[item.id] { Trouble(words: trouble) }
  }

  /// Just sent, from the stack, which only has cards that need you. It must not get
  /// taller now: it would jump, and a click would miss it.
  private var isLeaving: Bool { item.status == .needsAgent && board.arrangement == .stack }

  private var answerStatus: AnswerStatus? {
    isLeaving ? nil : item.answerStatus(desk.sessions(for: item.id))
  }

  /// How far the answer you gave has got.
  @ViewBuilder private var status: some View {
    if let status = answerStatus {
      StatusRow(status: status, accepts: accepts) { await desk.help(item.id, $0) }
    }
  }

  @ViewBuilder private var waiting: some View {
    if !isLeaving, answerStatus == nil, let wait = item.waitNote(desk.session(of: item.id)) {
      Text(verbatim: wait).font(Type.ui(13)).foregroundStyle(Type.ink3)
    }
  }

  private func note(_ draft: Draft) -> some View {
    let hint = item.proposesToClose || board.showsOptions(item) ? item.fieldHint : "Reply…"
    let text = Binding { draft.text } set: { board.write($0, on: item) }
    return VStack(alignment: .leading, spacing: 10) {
      PastedPictures(files: draft.pictures, project: desk.project(of: item.id), draft: item.id)
      box(.note, hint: hint, text: text, lines: style == .beside ? 4...12 : 1...5)
    }
    .padding(.horizontal, 14).padding(.vertical, 11)
    .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(Type.strong).allowsHitTesting(false))
    // Behind the pictures, whose clicks are not for the text.
    .background {
      RoundedRectangle(cornerRadius: 11).fill(Type.field).contentShape(.rect)
        .gesture(click(into: .note))
    }
  }

  private var buttonRow: some View {
    HStack(alignment: .bottom, spacing: 10) { buttons }
      .onGeometryChange(for: CGPoint.self) {
        // The corner that stays when "OK" becomes "Send".
        let frame = $0.frame(in: .named(ListView.space))
        return CGPoint(x: frame.maxX.rounded(), y: frame.maxY.rounded())
      } action: {
        rule.wrappedValue.press.lies(at: $0, since: .now)
      }
      .onChange(of: shown) { rule.wrappedValue.press.changed(at: .now) }
      // Claude has written something new, which you can't have read yet.
      .onChange(of: item.version) { rule.wrappedValue.press.changed(at: .now) }
  }

  private func click(into field: Field) -> some Gesture {
    TapGesture().onEnded {
      calls.wrappedValue[field, default: 0] += 1
      board.use(item.id)
    }
  }

  private func box(
    _ field: Field, hint: String, text: Binding<String>, lines: ClosedRange<Int> = 1...5
  ) -> TextBox {
    TextBox(
      hint: hint, text: text, lines: lines, name: "\(item.id)/\(field.rawValue)",
      calls: calls.wrappedValue[field, default: 0], onClick: { board.use(item.id) },
      onPictures: { pictures in Task { await desk.paste(pictures, on: item.id) } }
    ) { hasCursor in
      let rule = rule.wrappedValue
      if hasCursor {
        rule.field = field
        board.enter(item.id)
      } else if rule.field == field {
        rule.field = nil
        // It may only be on its way to the card's other field.
        Task { if rule.field == nil { board.leave(item.id) } }
      }
    }
  }

  // MARK: options

  @ViewBuilder private func options(_ draft: Draft) -> some View {
    if item.kind == .suggestion {
      OptionRow(label: "Approve", isOn: draft.verdict == .approve) {
        board.pick(.approve, on: item)
      }
      .id(Verdict.approve.rawValue)
      OptionRow(label: "Reject", isOn: draft.verdict == .reject) { board.pick(.reject, on: item) }
        .id(Verdict.reject.rawValue)
    } else {
      let picksMany = item.kind == .multiChoice
      ForEach(item.options ?? [], id: \.id) { option in
        OptionRow(
          label: option.label, hint: option.description, isOn: draft.picks.contains(option.id),
          picksMany: picksMany
        ) { board.pick(option.id, on: item) }
      }
      if item.allowOther == true { other(draft, picksMany: picksMany) }
    }
  }

  private func other(_ draft: Draft, picksMany: Bool) -> some View {
    let isOn = draft.picks.contains(Answer.other)
    return HStack(alignment: .firstTextBaseline, spacing: 12) {
      Button {
        board.pick(Answer.other, on: item)
      } label: {
        HStack(spacing: 12) {
          OptionMark(isOn: isOn, picksMany: picksMany)
          Text("Other").font(Type.ui(16.5))
        }
        .contentShape(.rect)
      }
      .accessibilityAddTraits(isOn ? .isSelected : [])
      box(
        .other, hint: "Something else…",
        text: Binding { draft.other } set: { board.writeOther($0, on: item) }
      )
      .simultaneousGesture(click(into: .other))
    }
    .modifier(OptionBox(isOn: isOn))
  }

  // MARK: closing

  @ViewBuilder private var proposal: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text("Claude thinks this is done").font(Type.ui(13.5, 500)).foregroundStyle(Type.ink3)
      if let summary = item.resolution.summary {
        MarkdownView(summary) { Task { await board.openWebPage(from: item.id) } }
      }
    }
  }

  // MARK: buttons

  private var shown: Buttons {
    if !item.proposesToClose { return .send }
    // Agreeing would throw away what is written here.
    return hasNote || desk.isSending(item.id) ? .keepOpen : .agree
  }

  @ViewBuilder private var buttons: some View {
    let isSending = desk.isSending(item.id)
    // Only what waits for you can wait longer.
    if item.isPutAside || item.status == .needsHuman {
      AnswerButton(
        label: item.isPutAside ? "Bring back" : "Later", isEnabled: !isSending, accepts: accepts
      ) {
        window.releaseField()
        await board.putAside(item.id, !item.isPutAside)
      }
    }
    switch shown {
    case .send:
      let label = item.kind == .result && !hasNote ? "OK" : "Send"
      AnswerButton(
        label: isSending ? "Sending…" : label, isMain: true, isEnabled: board.canSend(item),
        fills: fills, accepts: accepts
      ) { await board.send(item.id) }
    case .keepOpen:
      AnswerButton(
        label: isSending ? "Sending…" : "Send and keep open", isMain: true,
        isEnabled: !isSending && !isAdding, fills: fills, accepts: accepts
      ) { await board.keepOpen(item.id) }
    case .agree:
      AnswerButton(label: "Keep open", accepts: accepts) { await board.keepOpen(item.id) }
      AnswerButton(label: "Agree & resolve", isMain: true, fills: fills, accepts: accepts) {
        await board.agree(item.id)
      }
    }
  }

  private var fills: Bool { style == .beside }

  private func accepts(clicks: Int?) -> Bool {
    rule.wrappedValue.press.accepts(clicks: clicks, at: .now, in: window.moves)
  }
}

/// Hides the options, or shows them again; what is picked can still be read.
private struct OptionsFold: View {
  let item: Item
  let draft: Draft
  let isHidden: Bool
  @Environment(WindowParts.self) private var window

  var body: some View {
    let count = item.optionCount
    Button {
      window.hideOptions(item.id)
    } label: {
      HStack(spacing: 6) {
        Image(systemName: "chevron.right").font(.system(size: 10, weight: .bold))
          .rotationEffect(.degrees(isHidden ? 0 : 90))
        Text(verbatim: isHidden ? "Show \(count) option\(count == 1 ? "" : "s")" : "Hide options")
        if isHidden, let picked = Answer.pickedWords(draft, on: item) {
          Text(verbatim: picked).foregroundStyle(Type.blue).lineLimit(1).padding(.leading, 8)
        }
        Spacer(minLength: 0)
      }
      .font(Type.ui(14, 500)).foregroundStyle(Type.ink3).contentShape(.rect)
    }
  }
}

/// An option you can press.
private struct OptionRow: View {
  let label: String
  var hint: String?
  let isOn: Bool
  var picksMany = false
  let press: () -> Void

  var body: some View {
    Button(action: press) {
      HStack(spacing: 12) {
        OptionMark(isOn: isOn, picksMany: picksMany)
        VStack(alignment: .leading, spacing: 1) {
          Text(verbatim: label).font(Type.ui(16.5))
          if let hint { Text(verbatim: hint).font(Type.ui(14)).foregroundStyle(Type.ink2) }
        }
        .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
        Spacer(minLength: 0)
      }
      .modifier(OptionBox(isOn: isOn)).contentShape(.rect)
    }
    .accessibilityAddTraits(isOn ? .isSelected : [])
  }
}

/// What you answered, in place of the options.
private struct SettledRow: View {
  let words: String
  let change: () -> Void

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      Text(verbatim: words).foregroundStyle(Type.ink2)
        .fixedSize(horizontal: false, vertical: true)
      Button(action: change) {
        Text("Change").underline().foregroundStyle(Type.blue).contentShape(.rect)
      }
      .accessibilityLabel("Change your answer")
    }
    .font(Type.ui(14.5, 500))
  }
}

/// How far your answer has got on its way to Claude.
private struct StatusRow: View {
  let status: AnswerStatus
  let accepts: (_ clicks: Int?) -> Bool
  let press: (AnswerStatus.Help) async -> Void

  var body: some View {
    let (ink, paper) =
      status.step == .delivered
      ? (Type.pair(0x1F5B39, 0x74D19D), Type.pair(0xE2F1E6, 0x1C2F2B))
      : status.step == .waiting
        ? (Type.pair(0x6E4A0E, 0xECB85E), Type.pair(0xFCEFD9, 0x332C22))
        : (Type.ink2, Type.field)
    HStack(spacing: 12) {
      VStack(alignment: .leading, spacing: 1) {
        HStack(spacing: 5) {
          if status.step == .delivered {
            Text(verbatim: "✓✓").font(Type.ui(12, 600)).accessibilityHidden(true)
          }
          Text(verbatim: status.title).font(Type.ui(14.5, 600))
        }
        Text(verbatim: status.words).font(Type.ui(14))
      }
      .foregroundStyle(ink).fixedSize(horizontal: false, vertical: true)
      .accessibilityElement(children: .combine)
      Spacer(minLength: 0)
      if let help = status.help {
        AnswerButton(label: help.label, isMain: true, accepts: accepts) { await press(help) }
          .accessibilityHint(help.hint)
      }
    }
    .padding(.horizontal, 14).padding(.vertical, 10)
    .background(paper, in: .rect(cornerRadius: 11))
  }
}

/// The paper an option lies on.
private struct OptionBox: ViewModifier {
  let isOn: Bool
  func body(content: Content) -> some View {
    content.padding(.horizontal, 16).padding(.vertical, 10)
      .frame(maxWidth: .infinity, minHeight: 50, alignment: .leading)
      .background(isOn ? Type.tint : Type.paper, in: .rect(cornerRadius: 11))
      .overlay(
        RoundedRectangle(cornerRadius: 11).strokeBorder(isOn ? Type.blue : Type.rule))
  }
}

/// Round to pick one, square to pick several.
private struct OptionMark: View {
  let isOn: Bool
  let picksMany: Bool
  var body: some View {
    Group {
      if picksMany {
        RoundedRectangle(cornerRadius: 5)
          .fill(isOn ? Type.blue : .clear).strokeBorder(
            isOn ? Type.blue : Type.strong, lineWidth: 1.5
          )
          .overlay {
            if isOn {
              Image(systemName: "checkmark").font(.system(size: 10, weight: .bold))
                .foregroundStyle(Type.onBlue)
            }
          }
      } else {
        Circle().strokeBorder(isOn ? Type.blue : Type.strong, lineWidth: isOn ? 5 : 1.5)
      }
    }
    .frame(width: 17, height: 17).accessibilityHidden(true)
  }
}

private struct AnswerButton: View {
  let label: String
  var isMain = false
  var isEnabled = true
  /// Takes the room that is left.
  var fills = false
  /// See `PressRule`.
  let accepts: (_ clicks: Int?) -> Bool
  let press: () async -> Void
  /// The clicks that were refused; the button is dimmed for a moment after each.
  private let refused = State(initialValue: 0)
  private let isDimmed = State(initialValue: false)

  var body: some View {
    Button {
      guard accepts(NSEvent.clicks) else {
        dim()
        return
      }
      Task { await press() }
    } label: {
      Text(verbatim: label).font(Type.ui(16, 600)).foregroundStyle(isMain ? Type.onBlue : Type.ink2)
        .padding(.horizontal, isMain ? 18 : fills ? 34 : 17)
        .frame(maxWidth: isMain && fills ? .infinity : nil).frame(height: 43)
        .fixedSize(horizontal: !(isMain && fills), vertical: true)
        .background(
          isMain ? Type.blue.opacity(isEnabled ? 1 : 0.45) : .clear, in: .rect(cornerRadius: 11)
        )
        .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(isMain ? .clear : Type.strong))
        .contentShape(.rect)
    }
    .disabled(!isEnabled)
    .opacity(isDimmed.wrappedValue ? 0.35 : 1)
  }

  /// From here and not from the view, which comes back each time you scroll to it.
  private func dim() {
    refused.wrappedValue += 1
    isDimmed.wrappedValue = true
    let count = refused.wrappedValue
    Task {
      try? await Task.sleep(for: PressRule.pause)
      if refused.wrappedValue == count { isDimmed.wrappedValue = false }
    }
  }
}
