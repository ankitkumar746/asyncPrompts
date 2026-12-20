import AppKit
import Carbon.HIToolbox
import DeskCore
import SwiftUI

/// Opens the cards over whatever you are doing, and closes them again. Out of
/// sight, the window and its views are kept as long as the cards are (`Visit`),
/// so that opening again is quick.
final class CardsWindow: NSObject, NSWindowDelegate {
  /// What a window is made for. Another place needs another window.
  struct Place: Equatable {
    var screen: NSRect
    /// Kept free at the bottom and at the left, for the Dock.
    var floor: CGFloat
    var left: CGFloat
    /// "Reduce transparency" is on.
    var isSolid: Bool
  }

  private let board: Board
  private let visit: Visit
  private let pictures: Pictures
  /// The app's own check runs: take no keys or clicks from the person at the Mac.
  private let isChecking: Bool

  private(set) var panel: Panel?
  private(set) var parts: WindowParts?
  private var place: Place?
  /// Where to open. The app's own check can change it.
  var findPlace = CardsWindow.placeInSight
  /// Counts the fades, to tell whether one that ends is still the last.
  private var fades = 0
  var hub = TabStatus.Hub.asleep { didSet { parts?.hub = hub } }

  init(_ board: Board, visit: Visit, pictures: Pictures, isChecking: Bool) {
    self.board = board
    self.visit = visit
    self.pictures = pictures
    self.isChecking = isChecking
  }

  func toggle() { visit.isOpen ? close() : open() }

  func open() {
    guard !visit.isOpen, let place = findPlace() else { return }
    if place != self.place { takeDown() }
    visit.open()
    let panel = panel ?? build(in: place)
    parts?.sight.isHidden = false
    if !panel.isVisible { panel.alphaValue = 0 }
    panel.ignoresMouseEvents = isChecking
    panel.takesKeys = !isChecking
    panel.orderFrontRegardless()
    if !isChecking { panel.makeKey() }
    // macOS puts the cursor in the first field; you have not chosen that card.
    panel.makeFirstResponder(nil)
    fade(panel, to: 1, in: 0.16)
  }

  func close() {
    guard visit.isOpen, let panel else { return }
    // A field hands over letters that are still being put together.
    panel.makeFirstResponder(nil)
    parts?.sight.isHidden = true
    visit.close()
    // What you type from now on is for the app you work in. Only a window that
    // goes gives the keyboard back, so it goes, and fades out without it.
    let hasKeys = panel.isKeyWindow
    panel.takesKeys = false
    panel.ignoresMouseEvents = true
    if hasKeys {
      panel.orderOut(nil)
      panel.orderFrontRegardless()
    }
    fade(panel, to: 0, in: 0.14) { panel.orderOut(nil) }
  }

  /// Lets go of the window and every view in it.
  func takeDown() {
    guard let panel else { return }
    parts?.sight.end()
    panel.delegate = nil
    panel.onKey = nil
    panel.orderOut(nil)
    panel.contentView = nil
    self.panel = nil
    parts = nil
    place = nil
  }

  func windowDidResignKey(_ notification: Notification) { close() }

  /// `done` is left out when another fade has begun in the meantime.
  private func fade(
    _ panel: Panel, to alpha: CGFloat, in seconds: Double,
    then done: @escaping @MainActor @Sendable () -> Void = {}
  ) {
    fades += 1
    NSAnimationContext.runAnimationGroup {
      $0.duration = seconds
      panel.animator().alphaValue = alpha
    } completionHandler: { [weak self, fades] in
      MainActor.assumeIsolated { if self?.fades == fades { done() } }
    }
  }

  // MARK: what is in it

  private func build(in place: Place) -> Panel {
    let parts = WindowParts(board, visit: visit, pictures: pictures, hub: hub)
    parts.close = { [weak self] in self?.close() }
    let panel = Panel(level: .statusBar)
    panel.hasShadow = false
    panel.title = "asyncPrompts"  // for VoiceOver
    if isChecking { panel.pointer = NSPoint(x: -1, y: -1) }
    panel.delegate = self
    panel.onKey = { [weak self] in self?.press($0) ?? false }
    panel.setFrame(place.screen, display: false)
    panel.contentView = Self.content(of: parts, in: place)
    self.parts = parts
    self.panel = panel
    self.place = place
    return panel
  }

  /// The screen with the pointer: that is where you are looking.
  private static func placeInSight() -> Place? {
    let screens = NSScreen.screens
    guard
      let screen = screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) })
        ?? screens.first
    else { return nil }
    return Place(
      screen: screen.frame, floor: floor(of: screen),
      left: max(0, screen.visibleFrame.minX - screen.frame.minX),
      isSolid: NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency)
  }

  /// Just above the Dock, or a small gap on a screen without one.
  private static func floor(of screen: NSScreen) -> CGFloat {
    let dock = screen.visibleFrame.minY - screen.frame.minY
    return dock > 10 ? dock + 6 : 36
  }

  private static func content(of parts: WindowParts, in place: Place) -> NSView {
    let size = place.screen.size
    let overlay = Overlay(
      desk: parts.board.desk, size: size, floor: place.floor, left: place.left)
    let cards = NSHostingView(rootView: overlay.environment(parts))
    cards.sizingOptions = []
    let root = NSView(frame: NSRect(origin: .zero, size: size))
    for view in backdrop(isSolid: place.isSolid) + [cards] {
      view.frame = root.bounds
      root.addSubview(view)
    }
    return root
  }

  /// The desktop, softened and dimmed; or a solid sheet with "Reduce transparency".
  private static func backdrop(isSolid: Bool) -> [NSView] {
    let dim = CAGradientLayer()
    dim.colors = (isSolid ? [1, 1, 1] : [0.3, 0.3, 0.5]).map {
      NSColor(red: 0.06, green: 0.07, blue: 0.1, alpha: $0).cgColor
    }
    dim.locations = [0, 0.7, 1]
    let sheet = NSView()
    sheet.layer = dim
    sheet.wantsLayer = true
    if isSolid { return [sheet] }
    let blur = NSVisualEffectView()
    blur.material = .fullScreenUI
    blur.blendingMode = .behindWindow
    blur.state = .active
    blur.appearance = NSAppearance(named: .darkAqua)
    blur.alphaValue = 0.3
    return [blur, sheet]
  }

  // MARK: keys

  /// True when the key was meant for the window, not for what is in it.
  private func press(_ event: NSEvent) -> Bool {
    guard visit.isOpen else { return true }  // Kept out of sight, it has no use for keys.
    let field = (panel?.firstResponder as? NSTextView).flatMap { $0.isEditable ? $0 : nil }
    let meaning = WindowKey(
      Self.key(event), command: event.modifierFlags.contains(.command), isRepeat: event.isARepeat,
      typing: field != nil, composing: field?.hasMarkedText() == true)
    switch meaning {
    case .close: close()
    case .send: Task { await board.sendInUse() }
    case .newLine: field?.insertNewlineIgnoringFieldEditor(nil)
    case .scroll(let scroll): scrollList(scroll)
    case .ignored: break
    case .passedOn: return false
    }
    return true
  }

  private func scrollList(_ scroll: WindowKey.Scroll) {
    guard let list = panel?.list, let content = list.documentView else { return }
    let seen = list.contentView.bounds
    let step: CGFloat =
      switch scroll {
      case .lineUp: -60
      case .lineDown: 60
      // Less than all of it, so you see where you were.
      case .pageUp: 160 - seen.height
      case .pageDown: seen.height - 160
      }
    let end = max(0, content.frame.height - seen.height)
    list.contentView.scroll(to: NSPoint(x: seen.minX, y: min(end, max(0, seen.minY + step))))
    list.reflectScrolledClipView(list.contentView)
  }

  private static func key(_ event: NSEvent) -> WindowKey.Key {
    switch Int(event.keyCode) {
    case kVK_Escape: .escape
    case kVK_Return, kVK_ANSI_KeypadEnter: .enter
    case kVK_UpArrow: .scrolling(.lineUp)
    case kVK_DownArrow: .scrolling(.lineDown)
    case kVK_PageUp: .scrolling(.pageUp)
    case kVK_PageDown: .scrolling(.pageDown)
    case kVK_LeftArrow, kVK_RightArrow: .sideways
    default: .other
    }
  }
}
