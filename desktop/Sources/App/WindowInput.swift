import AppKit
import Carbon.HIToolbox
import DeskCore
import SwiftUI

/// Keys, swipes and clicks in the cards' window.
extension CardsWindow {
  /// A click during a flip is for the card itself, not for its picture.
  func showRealCards() {
    guard parts?.isTurning == true else { return }
    stage?.finish()
    panel?.contentView?.layoutSubtreeIfNeeded()
  }

  /// The field you type in.
  private var field: NSTextView? {
    (panel?.firstResponder as? NSTextView).flatMap { $0.isEditable ? $0 : nil }
  }

  // MARK: keys

  /// True when the key was meant for the window, not for what is in it.
  func press(_ event: NSEvent) -> Bool {
    guard visit.isOpen else { return true }  // Kept out of sight, it has no use for keys.
    if parts?.isChoosing == true {
      // The list of projects lies over everything else.
      if Self.key(event) == .escape, !event.isARepeat { parts?.isChoosing = false }
      return !event.modifierFlags.contains(.command)
    }
    if parts?.enlarged != nil {
      if Self.key(event) == .escape, !event.isARepeat { parts?.shrink() }
      return !event.modifierFlags.contains(.command)
    }
    if parts?.isWriting == true { return pressInBar(event) }
    let field = field
    let meaning = WindowKey(
      Self.key(event), in: board.arrangement, isBig: board.big != nil,
      command: event.modifierFlags.contains(.command), isRepeat: event.isARepeat,
      typing: field != nil, composing: field?.hasMarkedText() == true)
    if ![.close, .back, .shrink, .reload].contains(meaning), field == nil || meaning == .send, !board.accepts(meaning.rule) {
      return true
    }
    switch meaning {
    case .close: close()
    case .back: parts?.goBack()
    case .shrink: parts?.makeSmall()
    case .reload: parts?.reload()
    case .send:
      showRealCards()
      Task { await board.sendInUse() }
    case .newLine: field?.insertNewlineIgnoringFieldEditor(nil)
    case .scroll(let scroll): scrollList(scroll)
    case .flip(let next):
      // Held down, the key turns one card after the other.
      if !event.isARepeat || parts?.isTurning == false { parts?.flip(next: next) }
    case .pick(let number):
      showRealCards()
      parts?.pickedByKey = board.pick(number: number)
    case .message: parts?.write()
    case .ignored: break
    case .passedOn: return false
    }
    return true
  }

  /// The same while the message bar is open.
  private func pressInBar(_ event: NSEvent) -> Bool {
    let meaning = MessageKey(
      Self.key(event), command: event.modifierFlags.contains(.command), isRepeat: event.isARepeat,
      composing: field?.hasMarkedText() == true, isEmpty: board.desk.message.isEmpty,
      showsMessages: parts?.showsMessages == true)
    switch meaning {
    case .send: parts?.sendMessage()
    case .newLine:
      guard let field else { return false }  // It may press the button that has the focus.
      field.insertNewlineIgnoringFieldEditor(nil)
    case .close: parts?.escape()
    case .show(let isShown): parts?.showsMessages = isShown
    case .ignored: break
    case .passedOn: return false
    }
    return true
  }

  private func scrollList(_ scroll: WindowKey.Scroll) {
    let list = parts?.board.big == nil ? panel?.list : parts?.places[.bigText].flatMap { panel?.scroller(at: $0) }
    guard let list, let content = list.documentView else { return }
    let seen = list.contentView.bounds
    // Less than all of it, so you see where you were.
    let page = max(seen.height - 160, seen.height / 2)
    let step: CGFloat =
      switch scroll {
      case .lineUp: -60
      case .lineDown: 60
      case .pageUp: -page
      case .pageDown: page
      }
    let end = max(0, content.frame.height - seen.height)
    list.contentView.scroll(to: NSPoint(x: seen.minX, y: min(end, max(0, seen.minY + step))))
    list.reflectScrolledClipView(list.contentView)
  }

  private static func key(_ event: NSEvent) -> WindowKey.Key {
    switch Int(event.keyCode) {
    case kVK_Escape: .escape
    case kVK_Return, kVK_ANSI_KeypadEnter: .enter
    case kVK_UpArrow: .up
    case kVK_DownArrow: .down
    case kVK_LeftArrow: .left
    case kVK_RightArrow: .right
    case kVK_PageUp: .pageUp
    case kVK_PageDown: .pageDown
    case kVK_ANSI_R: .r
    // By what it writes: on many keyboards it is with Shift, and elsewhere.
    default:
      event.characters == "/"
        ? .slash : event.characters.flatMap { Int($0) }.map { .digit($0) } ?? .other
    }
  }

  // MARK: the pointer

  /// From the window's upper left corner; nil when it is not in there.
  func point(at pointer: CGPoint?) {
    guard visit.isOpen, let parts else { return }
    let isCovered = parts.isChoosing || parts.isWriting || parts.enlarged != nil
    var places = parts.infoPlaces
    if board.big != nil {
      places = places.filter { if case .created = $0.key { true } else { false } }
    }
    parts.tips.point(at: isCovered ? nil : pointer, in: places, box: parts.places[.box])
  }

  // MARK: swipes and the mouse wheel

  /// True when it was meant for the stack, not for a text under the pointer.
  func swipe(_ event: NSEvent) -> Bool { turns(event) || reachesText(event) }

  /// "Scroll to end" lies over a text, and would keep the wheel from it.
  private func reachesText(_ event: NSEvent) -> Bool {
    guard event.type == .scrollWheel, visit.isOpen, let parts, let panel, !parts.isChoosing,
      !parts.isWriting, let content = panel.contentView
    else { return false }
    let height = panel.frame.height
    let pointer = CGPoint(x: event.locationInWindow.x, y: height - event.locationInWindow.y)
    let button = parts.places.first {
      if case .toEnd = $0.key { $0.value.contains(pointer) } else { false }
    }
    guard let button else { return false }
    let above = NSPoint(x: pointer.x, y: height - button.value.minY + 4)
    guard let text = content.hitTest(content.superview?.convert(above, from: nil) ?? above) else {
      return false
    }
    text.scrollWheel(with: event)
    return true
  }

  private func turns(_ event: NSEvent) -> Bool {
    // While you choose a project, what lies under its list takes the wheel.
    guard visit.isOpen, let parts, !parts.isChoosing else { return false }
    if let enlarged = parts.enlarged {
      zoom(enlarged, with: event)
      return true
    }
    // The cards wait behind the bar; your messages scroll by themselves.
    if parts.isWriting { return !parts.showsMessages }
    if board.big != nil { return false }  // Its text scrolls; the cards wait behind it.
    guard event.type == .scrollWheel, board.arrangement == .stack else { return false }
    let distance = Self.distance(of: event)
    let part: Swipe.Part =
      if event.momentumPhase != [] {
        .glide
      } else if event.phase == [] {
        .wheel
      } else {
        event.phase == .mayBegin ? .resting : event.phase == .began ? .began : .moved
      }
    let meaning = swipe.turn(
      part, by: distance, across: event.scrollingDeltaX, at: event.timestamp,
      textRoom: textRoom(at: event.locationInWindow, toward: event.scrollingDeltaY))
    switch meaning {
    case .flip(let next): parts.flip(next: next)
    case .passedOn: return false
    case .ignored: break
    }
    return true
  }

  /// As the fingers move, whichever way the texts follow them: more than 0 is down.
  private static func distance(of event: NSEvent) -> CGFloat {
    event.isDirectionInvertedFromDevice ? event.scrollingDeltaY : -event.scrollingDeltaY
  }

  /// Two fingers that move up, or apart, make the picture larger where the pointer is.
  private func zoom(_ enlarged: Enlarged, with event: NSEvent) {
    // Not on its way back, nor by the glide after the fingers are lifted.
    guard enlarged.isOut, let height = panel?.frame.height else { return }
    let pointer = CGPoint(x: event.locationInWindow.x, y: height - event.locationInWindow.y)
    if event.type == .magnify {
      enlarged.zoom.zoom(by: 1 + event.magnification, at: pointer)
    } else if event.momentumPhase == [], event.scrollingDeltaY != 0 {
      let distance = Self.distance(of: event)
      if event.hasPreciseScrollingDeltas {
        enlarged.zoom.zoom(by: Zoom.factor(for: distance), at: pointer)
      } else {
        // A wheel turns in steps, and says how many lines each is.
        withAnimation(.easeOut(duration: 0.12)) {
          enlarged.zoom.zoom(by: Zoom.factor(for: distance * 12), at: pointer)
        }
      }
    }
  }

  /// How far the front card's text can still scroll, if the pointer is on it. The
  /// field you type in keeps what is meant for it.
  private func textRoom(at pointer: NSPoint, toward delta: CGFloat) -> CGFloat {
    func isOver(_ view: NSView) -> Bool { view.convert(view.bounds, to: nil).contains(pointer) }
    if let field, isOver(field) { return .infinity }
    // So does one whose text does not fit, also when the cursor is elsewhere.
    if panel?.fields.contains(where: { $0.canScroll && isOver($0) }) == true { return .infinity }
    guard let panel, panel.canScroll, let list = panel.list, isOver(list) else { return 0 }
    let above = list.contentView.bounds.minY
    let below = panel.overflow - above
    return delta < 0 ? below : delta > 0 ? above : max(above, below)
  }
}

extension WindowKey {
  fileprivate var rule: KeyRule.Key {
    switch self {
    case .send, .pick: .answer
    case .flip: .flip
    case .close, .back, .shrink, .reload, .newLine, .scroll, .message, .ignored, .passedOn: .other
    }
  }
}

extension Panel {
  /// How much of the text is out of sight, above and below.
  var overflow: CGFloat {
    guard let list, let text = list.documentView else { return 0 }
    return text.frame.height - list.contentView.bounds.height
  }
  var canScroll: Bool { overflow > 1 }

  /// What can be seen of the front card's text once it is scrolled: where that is
  /// in the text can only be guessed when it is drawn anew. Takes 6 MB for a moment,
  /// so not for a text at its top.
  var seenText: SeenText? {
    guard canScroll, let list, let text = list.documentView else { return nil }
    let seen = text.visibleRect
    guard seen.minY > 1 else { return nil }
    // As sharp as the picture it goes into; see `PictureScale`.
    let scale = PictureScale.of(seen.size, on: backingScaleFactor, room: seen.height)
    guard
      let image = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: Int(seen.width * scale),
        pixelsHigh: Int(seen.height * scale), bitsPerSample: 8, samplesPerPixel: 4,
        hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0,
        bitsPerPixel: 0)?.retagging(with: .sRGB)
    else { return nil }
    image.size = seen.size
    text.cacheDisplay(in: seen, to: image)
    return image.cgImage.map {
      SeenText(
        image: $0, size: seen.size, hasMoreBelow: text.bounds.maxY - seen.maxY > 1)
    }
  }
}
