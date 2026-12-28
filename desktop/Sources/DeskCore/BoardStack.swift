/// A change of the stack, for the window to show.
public struct StackMove: Equatable, Sendable {
  public enum Cause: Equatable, Sendable {
    /// You turned to the next card, or to the last one.
    case flip(next: Bool)
    /// You pressed a card behind.
    case bring
    /// The hub has taken the answer to this card, which is now with Claude or closed.
    case sent(String, Item.Status)
    /// You put this card aside for later, or brought it back from there.
    case putAside(String)
    /// Something the hub said.
    case event
    /// The cursor left a card that waits no more.
    case left

    /// The card you sent, or put aside.
    public var card: String? {
      switch self {
      case .sent(let id, _), .putAside(let id): id
      case .flip, .bring, .event, .left: nil
      }
    }
  }
  public var cause: Cause
  public var before: [Slot]
  public var after: [Slot]
  /// A sent card flies to its icon. Not over another card you write on, and not
  /// from a place where you don't see it.
  public var flies: Bool
  /// A big card lay over the stack, so nobody saw it change.
  public var wasBig = false

  /// Whether a turn that is still `playing` can go on: every card it moves ends
  /// where this change leaves it, and you have not turned again.
  public func leavesAlone(_ playing: StackMove) -> Bool {
    switch cause {
    case .flip, .bring: false
    case .sent, .putAside, .event, .left:
      playing.after.allSatisfy { old in
        after.contains {
          $0.item.id == old.item.id && $0.role == old.role && $0.y == old.y && $0.z == old.z
        }
      }
    }
  }
}

/// Shows what happens on the board, with motion.
@MainActor public protocol Stage: AnyObject {
  /// The answer on this card goes to the hub now.
  func willSend(_ item: Item)
  /// It did not arrive, or the card stays where it is.
  func stays(_ id: String)
  func moved(_ move: StackMove)
  /// Other cards are shown now, or none.
  func cleared()
}

extension Board {
  // MARK: what is shown

  /// The cards of the stack that can be seen, the front one first. None until
  /// all have come, so that they don't jump about.
  public var slots: [Slot] {
    guard isComplete, let project = desk.current, let stack = stacks[project] else { return [] }
    let closing = desk.resolved.filter { leaving.contains($0.id) }
    return stack.slots((desk.needs + desk.working + closing).filter(isShown))
  }

  /// How many cards wait behind the front one, also those that can't be seen.
  public var behind: Int {
    guard !slots.isEmpty, let project = desk.current, let stack = stacks[project] else { return 0 }
    return Set(shown(desk.needs + desk.working)).intersection(stack.ids).count - 1
  }

  /// Another card can come forward.
  public var canTurn: Bool { arrangement == .stack && behind > 0 }

  /// The cursor is in a card.
  public var isWriting: Bool { cursor != nil }

  public func show(_ arrangement: Arrangement) {
    guard arrangement != self.arrangement else { return }
    leaveList()
    grown = nil
    restack(.left) { letGoOfAll { _ in true } }
    self.arrangement = arrangement
    stage?.cleared()
    if arrangement.isHome {
      home = arrangement
      onArrange?(arrangement)
    }
  }

  /// A press on an icon: its list, or back from there.
  public func toggle(_ list: Arrangement) { show(arrangement == list ? home : list) }
  public func goBack() { show(home) }

  // MARK: the big card

  /// The card that nearly fills the window, over the others. In the stack only the
  /// front one can.
  public var big: Item? {
    guard let grown else { return nil }
    if arrangement == .stack { return slots.first.flatMap { $0.item.id == grown ? $0.item : nil } }
    return sections.lazy.flatMap(\.items).first { $0.id == grown }
  }
  public func grow(_ id: String) {
    grown = id
    guard let big else {
      grown = nil
      return
    }
    // Small again, it lies open in the list.
    if arrangement != .stack, !isUnfolded(big) { fold(id) }
  }
  public func shrink() { grown = nil }

  /// To the right of the text, or below it again, on every big card.
  public func moveAnswer() {
    answerPlace = answerPlace == .below ? .right : .below
    onAnswerPlace?(answerPlace)
  }

  /// Puts the options of a card out of the way, so there is more room for its text, or
  /// brings them back.
  public func hideOptions(_ id: String) { optionless.formSymmetricDifference([id]) }
  /// Not when Claude changed the card since you picked: you have to look at them again.
  public func hidesOptions(_ item: Item) -> Bool {
    optionless.contains(item.id)
      && !Answer.current(desk[draft: item.id], for: item).optionsChanged
  }

  // MARK: turning

  /// Down: the next card comes forward and this one goes last. Up:
  /// the last one comes forward.
  public func flip(next: Bool) {
    guard arrangement == .stack else { return }
    let shown = Set(shown(desk.needs + desk.working))
    turn(.flip(next: next)) { $0.flip(next: next, among: shown) }
  }

  /// A press on a card behind.
  public func bring(_ id: String) { turn(.bring) { $0.bring(id) } }

  /// Shows this card wherever it is now, and open.
  public func find(_ id: String) {
    guard let item = card(id) else { return }
    if !desk.shows(item) {
      if item.isPutAside {
        desk.filter = [Desk.later]
      } else if desk.isAll {
        desk.filter.insert(item.shownPriority ?? 0)
      } else {
        desk.filter = []
      }
    }
    if desk.needs.contains(where: { $0.id == id }) {
      goBack()
      if arrangement == .stack { return bring(id) }
    } else {
      show(item.status == .resolved ? .resolved : .working)
    }
    if !isUnfolded(item) { fold(id) }
  }

  private func turn(_ cause: StackMove.Cause, _ change: (inout Stack) -> Void) {
    guard isComplete, let project = desk.current else { return }
    restack(cause) {
      change(&stacks[project, default: Stack()])
      // It is no longer in front, so you are done with it.
      let front = slots.first?.item.id
      if grown != nil { grown = front }
      letGoOfAll { $0 != front }
    }
  }

  private func shown(_ items: [Item]) -> [String] { items.filter(isShown).map(\.id) }
  /// One that is on its way keeps its place until it goes.
  private func isShown(_ item: Item) -> Bool { desk.shows(item) || leaving.contains(item.id) }

  /// Does what may change the stack, and has the window show how it changed.
  /// `hasMoved`: false for a card that was sent and stays with Claude.
  func restack(_ cause: StackMove.Cause, hasMoved: Bool = true, _ change: () -> Void) {
    let before = slots
    let writing = cursor
    let seen = desk.onScreen
    let wasBig = big != nil
    change()
    if isComplete, let project = desk.current {
      stacks[project, default: Stack()].sync(
        needs: desk.needs, keeping: leaving.union(holding),
        among: Set(shown(desk.needs + desk.working)))
    }
    // It must not come back big.
    if big == nil { grown = nil }
    let after = slots
    let front = before.first?.item.id
    if front == after.first?.item.id {
      // It would answer something you can't have read yet. The buttons wait too.
      if let old = before.first?.item, let new = after.first?.item,
        old.isBrief != new.isBrief || old.version != new.version
      {
        keys.cardCame(at: .now, whileWriting: false)
      }
    } else {
      // The next time it comes forward it is new to you.
      if let front { reads(front, at: 0, in: .stack) }
      switch cause {
      case .flip, .bring: keys = KeyRule()
      case .sent, .putAside: keys.cardCame(at: .now, whileWriting: false)
      case .event, .left:
        keys.cardCame(at: .now, whileWriting: front != nil && front == writing)
      }
    }
    var isWorthShowing = arrangement == .stack && !before.lies(as: after)
    var flies = false
    if case .sent(let id, _) = cause {
      isWorthShowing = true
      flies =
        arrangement == .stack
        ? front == id : hasMoved && seen.contains(id) && (writing == nil || writing == id)
    }
    if case .putAside(let id) = cause { flies = arrangement == .stack ? front == id : seen.contains(id) }
    if isWorthShowing {
      stage?.moved(StackMove(cause: cause, before: before, after: after, flies: flies, wasBig: wasBig))
    }
  }

  // MARK: keys

  /// Whether a key is meant for the front card; see `KeyRule`.
  public func accepts(_ key: KeyRule.Key, at time: ContinuousClock.Instant = .now) -> Bool {
    arrangement != .stack || keys.accepts(key, at: time)
  }

  /// Picks the option with this number, counted from 1, on the big card or the
  /// front one, or takes the pick away. The option's id, or nil when there is none.
  @discardableResult public func pick(number: Int) -> String? {
    guard let item = big ?? (arrangement == .stack ? slots.first?.item : nil),
      item.status != .resolved, !item.proposesToClose, showsOptions(item)
    else { return nil }
    if item.kind == .suggestion {
      guard !item.isBrief, let verdict = [1: Verdict.approve, 2: .reject][number] else {
        return nil
      }
      pick(verdict, on: item)
      optionless.remove(item.id)
      return verdict.rawValue
    }
    guard let options = item.options, options.indices.contains(number - 1) else { return nil }
    pick(options[number - 1].id, on: item)
    optionless.remove(item.id)
    return options[number - 1].id
  }
}

extension [Slot] {
  /// The same cards in the same places, whatever they say.
  fileprivate func lies(as other: [Slot]) -> Bool {
    elementsEqual(other) { $0.item.id == $1.item.id && $0.role == $1.role }
  }
}
