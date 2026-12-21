import AppKit
import Carbon.HIToolbox
import DeskCore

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
    let field = field
    let meaning = WindowKey(
      Self.key(event), in: board.arrangement,
      command: event.modifierFlags.contains(.command), isRepeat: event.isARepeat,
      typing: field != nil, composing: field?.hasMarkedText() == true)
    if ![.close, .back, .reload].contains(meaning), field == nil || meaning == .send, !board.accepts(meaning.rule) {
      return true
    }
    switch meaning {
    case .close: close()
    case .back: parts?.goBack()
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
    case .ignored: break
    case .passedOn: return false
    }
    return true
  }

  private func scrollList(_ scroll: WindowKey.Scroll) {
    guard let list = panel?.list, let content = list.documentView else { return }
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
    default: event.characters.flatMap { Int($0) }.map { .digit($0) } ?? .other
    }
  }

  // MARK: the pointer

  /// From the window's upper left corner; nil when it is not in there.
  func point(at pointer: CGPoint?) {
    guard visit.isOpen, let parts else { return }
    parts.tips.point(
      at: parts.isChoosing ? nil : pointer, in: parts.infoPlaces, box: parts.places[.box])
  }

  // MARK: swipes and the mouse wheel

  /// True when it was meant for the stack, not for a text under the pointer.
  func swipe(_ event: NSEvent) -> Bool {
    guard visit.isOpen, let parts, let panel else { return false }
    if parts.isChoosing {
      // Only the list of projects scrolls, and nothing under it.
      let place = event.locationInWindow
      let pointer = CGPoint(x: place.x, y: panel.frame.height - place.y)
      return parts.places[.menu]?.contains(pointer) != true
    }
    guard board.arrangement == .stack else { return false }
    // As the fingers move, whichever way the texts follow them.
    let distance =
      event.isDirectionInvertedFromDevice ? event.scrollingDeltaY : -event.scrollingDeltaY
    let part: Swipe.Part =
      if event.momentumPhase != [] {
        .glide
      } else if event.phase == [] {
        .wheel
      } else {
        event.phase == .began ? .began : .moved
      }
    let meaning = swipe.turn(
      part, by: distance, across: event.scrollingDeltaX, at: event.timestamp,
      overText: isOverText(event.locationInWindow))
    switch meaning {
    case .flip(let next): parts.flip(next: next)
    case .passedOn: return false
    case .ignored: break
    }
    return true
  }

  /// Over the front card while its text is too long for it, or over the field
  /// you type in.
  private func isOverText(_ pointer: NSPoint) -> Bool {
    if let field, field.convert(field.bounds, to: nil).contains(pointer) { return true }
    guard let panel, panel.canScroll, let card = parts?.places[.front] else { return false }
    return card.contains(CGPoint(x: pointer.x, y: panel.frame.height - pointer.y))
  }
}

extension WindowKey {
  fileprivate var rule: KeyRule.Key {
    switch self {
    case .send, .pick: .answer
    case .flip: .flip
    case .close, .back, .reload, .newLine, .scroll, .ignored, .passedOn: .other
    }
  }
}

extension Panel {
  private var overflow: CGFloat {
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
