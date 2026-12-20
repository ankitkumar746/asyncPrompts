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
  /// How far the front card's text is scrolled.
  private let scrolled: () -> Scrolled
  /// Cards whose answer is on its way, as they were when it was sent.
  private var sent: [String: Picture] = [:]
  /// What is left to do for the turn that began last.
  private var turning: FrameSteps?
  /// Whose screen says when a frame begins.
  var clock: NSView
  /// "Reduce motion" is on. The app's own check can change it.
  var isCalm = { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }

  private var board: Board { window.board }

  init(_ window: WindowParts, motion: Motion, scrolled: @escaping () -> Scrolled) {
    self.window = window
    self.motion = motion
    clock = motion
    self.scrolled = scrolled
  }

  // MARK: what happens

  func willSend(_ item: Item) {
    guard window.visit.isOpen else { return }
    if board.arrangement == .all {
      sent[item.id] = window.places[.card(item.id)].flatMap { place in
        whole(item, style: .listed, width: place.width).map { Picture(picture: $0, place: place) }
      }
    } else if item.id == board.slots.first?.item.id {
      sent[item.id] = front(item)
    }
  }

  func stays(_ id: String) { sent[id] = nil }

  func cleared() {
    sent = [:]
    finish()
    motion.end()
  }

  /// Shows the real cards now, though the stack is still turning.
  func finish() {
    turning?.cancel()
    turning = nil
    motion.endFlip()
    showRealCards()
  }

  private func showRealCards() {
    if window.old != nil { window.old = nil }
    if window.isHalfBuilt { window.isHalfBuilt = false }
    if window.isMoving { window.isMoving = false }
  }

  func moved(_ move: StackMove) {
    finish()
    guard window.visit.isOpen else { return }
    var isSent = false
    var leave = {}
    if case .sent(let id, let status) = move.cause, let card = sent.removeValue(forKey: id) {
      isSent = true
      leave = { [self] in goes(card, to: status == .resolved ? .resolved : .working) }
    }
    // When the project opens, or a card leaves with the cursor, nothing moves.
    guard board.arrangement == .stack, !move.before.isEmpty, move.cause != .left else {
      leave()
      return
    }
    if move.before.first?.item.id == move.after.first?.item.id {
      leave()
      showReply(in: move)
      return
    }
    if !isCalm() {
      turn(move, withoutFront: isSent, with: leave)
    } else {
      leave()
      if !isSent, let old = move.before.first.flatMap({ front($0.item) }) {
        motion.fade(old.picture, at: old.place)
      }
    }
    // VoiceOver was reading the card that is no longer in front.
    if let new = move.after.first {
      AccessibilityNotification.Announcement(new.item.shownTitle).post()
    }
  }

  /// A card flies to one of the icons at the left.
  private func goes(_ card: Picture, to icon: WindowParts.Spot) {
    if isCalm() {
      motion.fade(card.picture, at: card.place)
    } else if let icon = window.places[icon] {
      motion.suck(card.picture, from: card.place, to: CGPoint(x: icon.midX, y: icon.midY))
    }
  }

  /// Claude has answered: a small card flies from the hourglass to the stack.
  /// Not while you write, as it would cross the card you write on.
  private func showReply(in move: StackMove) {
    let before = Set(move.before.map(\.item.id))
    let hasReply = move.after.contains { $0.item.isNewFromClaude && !before.contains($0.item.id) }
    guard hasReply, !board.isWriting, !isCalm(), let icon = window.places[.working],
      let stack = window.places[.stack]
    else { return }
    motion.chip(
      from: CGPoint(x: icon.midX, y: icon.midY), to: CGPoint(x: stack.midX, y: stack.minY - 12))
  }

  /// Laying out a card takes SwiftUI half a frame and more, and a turn needs it
  /// three times: for two pictures and for the new front card. So each has a
  /// frame of its own, and the card, which is slowest, has two. Until the
  /// pictures are there, the old cards stay.
  private func turn(
    _ move: StackMove, withoutFront isSent: Bool, with leave: @escaping () -> Void
  ) {
    guard let place = window.places[.stack] else { return leave() }
    let isFlip = if case .flip = move.cause { true } else { false }
    let before = look(isSent ? Array(move.before.dropFirst()) : move.before, scrolled: scrolled())
    window.old = move.before
    let start = { [self] in
      let after = look(move.after, scrolled: Scrolled(), knowing: before)
      window.isMoving = true
      leave()
      motion.flip(out: before, in: after, at: place, arriving: isFlip) { [self] in
        turning?.cancel()
        showRealCards()
      }
    }
    let buildHalf = { [window] in
      window.isHalfBuilt = true
      window.old = nil
    }
    turning = FrameSteps(on: clock, [start, buildHalf, { [window] in window.isHalfBuilt = false }])
  }

  // MARK: pictures

  private var scale: CGFloat { motion.window?.backingScaleFactor ?? 2 }

  /// Takes the lines that are the same in `old` from there.
  private func look(_ slots: [Slot], scrolled: Scrolled, knowing old: Motion.Look? = nil)
    -> Motion.Look
  {
    let place = window.places[.stack] ?? .zero
    var look = Motion.Look(slots: slots, lines: [:])
    if let front = slots.first, front.role == .front {
      look.front = Snapshot(
        card(front.item, style: .front(room: place.height), width: place.width, scrolled: scrolled),
        scale: scale)
    }
    for slot in slots where slot.role == .line {
      let isSame = old?.slots.contains { $0.item == slot.item } == true
      look.lines[slot.item.id] =
        (isSame ? old?.lines[slot.item.id] : nil)
        ?? Snapshot(CardLine(item: slot.item, width: place.width), scale: scale)
    }
    return look
  }

  /// The front card with its paper, as it is on screen.
  private func front(_ item: Item) -> Picture? {
    guard let place = window.places[.stack],
      let picture = whole(
        item, style: .front(room: place.height), width: place.width, scrolled: scrolled())
    else { return nil }
    return Picture(picture: picture, place: CGRect(origin: place.origin, size: picture.size))
  }

  private func whole(
    _ item: Item, style: CardBody.Style, width: CGFloat, scrolled: Scrolled = Scrolled()
  ) -> Snapshot? {
    let card = card(item, style: style, width: width, scrolled: scrolled)
    return Snapshot(card.background(Type.paper, in: .rect(cornerRadius: 16)), scale: scale)
  }

  private func card(_ item: Item, style: CardBody.Style, width: CGFloat, scrolled: Scrolled)
    -> some View
  {
    CardBody(desk: board.desk, item: item, style: style).frame(width: width)
      .environment(window).environment(\.scrolled, scrolled).buttonStyle(.plain)
  }
}
