import AppKit
import DeskCore
import SwiftUI

/// Shows with motion what happens on the board: makes pictures of the cards, has
/// `Motion` play them, and shows the real cards again when they end.
final class StackStage: Stage {
  private struct Picture {
    var picture: Snapshot
    var place: CGRect
  }

  private let window: WindowParts
  private let motion: Motion
  /// What can be seen of the front card's text; nil when that is all of it.
  private let seenText: () -> SeenText?
  /// Cards whose answer is on its way, as they were when it was sent.
  private var sent: [String: Picture] = [:]
  /// What is left to do for the turn that began last.
  private var turning: FrameSteps?
  /// The sent card that flies once that turn begins.
  private var next: String?
  /// That turn, until its pictures have played.
  private var playing: StackMove?
  /// Whose screen says when a frame begins.
  var clock: NSView

  private var board: Board { window.board }

  init(_ window: WindowParts, motion: Motion, seenText: @escaping () -> SeenText?) {
    self.window = window
    self.motion = motion
    clock = motion
    self.seenText = seenText
  }

  // MARK: what happens

  func willSend(_ item: Item) {
    guard window.visit.isOpen else { return }
    window.sends(item)
    if board.arrangement != .stack {
      sent[item.id] = window.places[.card(item.id)].flatMap { place in
        whole(item, style: .listed, width: place.width).map { Picture(picture: $0, place: place) }
      }
    } else if item.id == board.slots.first?.item.id {
      sent[item.id] = front(item)
    }
  }

  func stays(_ id: String) {
    sent[id] = nil
    window.arrived(id)
  }

  func cleared() {
    sent = [:]
    finish()
    motion.end()
    window.landAll()
  }

  /// Shows the real cards now, though the stack is still turning.
  func finish() {
    turning?.cancel()
    turning = nil
    if let next { window.arrived(next) }
    next = nil
    motion.endFlip()
    showRealCards()
  }

  private func showRealCards() {
    playing = nil
    window.texts.end()
    if window.old != nil { window.old = nil }
    if window.built != .all { window.built = .all }
    if window.isMoving { window.isMoving = false }
  }

  func moved(_ move: StackMove) {
    let leave = flight(in: move)
    if leave == nil, let id = move.cause.card { window.arrived(id) }
    if let playing, move.leavesAlone(playing) {
      leave?()
      return showReply(in: move)
    }
    finish()
    guard window.visit.isOpen else { return }
    // When the project opens, or a card leaves with the cursor, nothing moves.
    guard board.arrangement == .stack, !move.before.isEmpty, move.cause != .left else {
      leave?()
      return
    }
    if move.before.first?.item.id == move.after.first?.item.id {
      leave?()
      showReply(in: move)
      return
    }
    // The old card is still there for a frame or two; no letter must reach it.
    window.releaseField()
    // The big card lay over the stack; what comes after it is simply there.
    if move.wasBig {
      leave?()
      if let new = move.after.first {
        AccessibilityNotification.Announcement(new.item.shownTitle).post()
      }
      return
    }
    if !window.isCalm() {
      if leave != nil, let id = move.cause.card { next = id }
      turn(move, with: leave)
    } else if let leave {
      leave()
    } else if let old = move.before.first.flatMap({ front($0.item) }) {
      motion.fade(old.picture, at: old.place)
    }
    // VoiceOver was reading the card that is no longer in front.
    if let new = move.after.first {
      AccessibilityNotification.Announcement(new.item.shownTitle).post()
    }
  }

  /// Has the card fly whose answer the hub has just taken, if it should.
  private func flight(in move: StackMove) -> (() -> Void)? {
    guard let id = move.cause.card, var card = sent.removeValue(forKey: id), move.flies else {
      return nil
    }
    let goal: WindowParts.Spot
    switch move.cause {
    case .sent(_, let status): goal = status == .resolved ? .resolved : .working
    // One you bring back goes nowhere you could see.
    case _ where board.card(id)?.isPutAside == true: goal = .info(.priority(Desk.later))
    default: return nil
    }
    if board.arrangement != .stack {
      // You may have scrolled since it was sent.
      guard let place = placeInSight(of: id) else { return nil }
      card.place = place
    }
    return { [self] in goes(id, card, to: goal) }
  }

  /// A card flies to one of the icons at the left, or up to "Later".
  private func goes(_ id: String, _ card: Picture, to icon: WindowParts.Spot) {
    next = nil
    if window.isCalm() {
      motion.fade(card.picture, at: card.place)
      window.arrived(id)
    } else if let place = window.places[icon] {
      motion.suck(card.picture, from: card.place, to: CGPoint(x: place.midX, y: place.midY))
      window.flies(id, to: icon, in: Motion.suckTime)
    } else {
      window.arrived(id)
    }
  }

  /// Where a card of the list lies now; nil when it is scrolled out of sight.
  private func placeInSight(of id: String) -> CGRect? {
    guard let place = window.places[.card(id)], let list = (motion.window as? Panel)?.list else {
      return nil
    }
    var seen = list.convert(list.bounds, to: nil)
    seen.origin.y = motion.bounds.height - seen.maxY  // counted from the top, as `places` is
    return place.intersects(seen) ? place : nil
  }

  /// Claude has answered: a small card flies from the hourglass to the stack.
  /// Not while you write, as it would cross the card you write on.
  private func showReply(in move: StackMove) {
    let before = Set(move.before.map(\.item.id))
    let hasReply = move.after.contains { $0.item.isNewFromClaude && !before.contains($0.item.id) }
    guard hasReply, !board.isWriting, !window.isCalm(), let icon = window.places[.working],
      let stack = window.places[.stack]
    else { return }
    motion.chip(
      from: CGPoint(x: icon.midX, y: icon.midY), to: CGPoint(x: stack.midX, y: stack.minY - 12))
  }

  /// Laying out a card takes SwiftUI half a frame and more, and a turn needs it
  /// three times: for two pictures and for the new front card. So each has a
  /// frame of its own, and the card, which is slowest, is built in three parts. Until the
  /// pictures are there, the old cards stay. `leave`: how the front card goes
  /// that was sent; else it goes behind.
  private func turn(_ move: StackMove, with leave: (() -> Void)?) {
    guard let place = window.places[.stack] else {
      leave?()
      return
    }
    let isFlip = if case .flip = move.cause { true } else { false }
    let seen = seenText()
    var before = Motion.Look(
      slots: leave == nil ? move.before : Array(move.before.dropFirst()), lines: [:])
    var after = Motion.Look(slots: move.after, lines: [:])
    window.old = move.before
    window.texts.begin()
    playing = move
    let drawOld = { [self] in before.front = paperless(before.slots, seen: seen) }
    let drawLines = { [self] in before.lines = lines(of: before.slots) }
    let drawNew = { [self] in after.front = paperless(after.slots) }
    let start = { [self] in
      after.lines = lines(of: after.slots, knowing: before)
      window.isMoving = true
      leave?()
      motion.flip(out: before, in: after, at: place, arriving: isFlip) { [self] in
        turning?.cancel()
        showRealCards()
      }
    }
    let buildTop = { [window] in
      window.built = .top
      window.old = nil
    }
    // The old card's texts are gone up to three frames later; else both took memory.
    let rest = {}
    let buildTexts = { [window] in window.built = .texts }
    let buildAll = { [window] in window.built = .all }
    turning = FrameSteps(
      on: clock, quick: [drawOld, drawLines, drawNew],
      then: [start, buildTop, rest, rest, rest, buildTexts, buildAll])
  }

  // MARK: pictures

  private var scale: CGFloat { motion.window?.backingScaleFactor ?? 2 }

  /// The front card without its paper, if one of `slots` is in front.
  private func paperless(_ slots: [Slot], seen: SeenText? = nil) -> Snapshot? {
    guard let front = slots.first, front.role == .front, let place = window.places[.stack] else {
      return nil
    }
    let card = card(
      front.item, style: .front(room: place.height), width: place.width, seen: seen)
    return Snapshot(
      card.environment(\.hasPaper, false), scale: scale, room: place.height, spare: motion.spare)
  }

  /// The lines of the cards behind. Those that are the same in `old` or in the
  /// last flip are taken from there.
  private func lines(of slots: [Slot], knowing old: Motion.Look? = nil) -> [String: Snapshot] {
    let width = window.places[.stack]?.width ?? 0
    let pixels = Int((width * scale).rounded())
    var lines: [String: Snapshot] = [:]
    let behind = slots.filter { $0.role == .line }.map(\.item)
    for item in behind {
      let isSame = old?.slots.contains { $0.item == item } == true
      lines[item.id] =
        (isSame ? old?.lines[item.id] : nil) ?? motion.line(of: item, width: pixels)
    }
    for item in behind where lines[item.id] == nil {
      lines[item.id] = Snapshot(
        CardLine(item: item, from: window.board.desk.projectName(of: item.id), width: width),
        scale: scale, spare: motion.spare)
    }
    return lines
  }

  /// The front card with its paper, as it is on screen.
  private func front(_ item: Item) -> Picture? {
    guard let place = window.places[.stack],
      let picture = whole(
        item, style: .front(room: place.height), width: place.width,
        seen: board.big == nil ? seenText() : nil)
    else { return nil }
    return Picture(picture: picture, place: CGRect(origin: place.origin, size: picture.size))
  }

  private func whole(
    _ item: Item, style: CardBody.Style, width: CGFloat, seen: SeenText? = nil
  ) -> Snapshot? {
    let card = card(item, style: style, width: width, seen: seen)
    let room: CGFloat? = if case .front(let room) = style { room } else { nil }
    return Snapshot(
      card.background(Type.paper, in: .rect(cornerRadius: 16)).edged(16), scale: scale, room: room,
      spare: motion.isStill ? motion.spare : { _, _ in nil })
  }

  private func card(_ item: Item, style: CardBody.Style, width: CGFloat, seen: SeenText?)
    -> some View
  {
    let room: CGFloat? = if case .front(let room) = style { room } else { CardText.most }
    return CardBody(desk: board.desk, item: item, style: style).frame(width: width)
      .environment(window).environment(\.seenText, seen).environment(\.pictureRoom, room).buttonStyle(.plain)
  }
}
