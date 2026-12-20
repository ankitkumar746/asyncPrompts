import AppKit
import Carbon.HIToolbox
import DeskCore
import SwiftUI

/// Opens the cards over whatever you are doing, and closes them again. The
/// window and its views exist only while it is open.
final class CardsWindow: NSObject, NSWindowDelegate {
  private let board: Board
  private let visit: Visit
  private let pictures: Pictures
  /// The app's own check runs: take no keys or clicks from the person at the Mac.
  private let isChecking: Bool

  private(set) var panel: Panel?
  private(set) var parts: WindowParts?
  var hub = TabStatus.Hub.asleep { didSet { parts?.hub = hub } }

  init(_ board: Board, visit: Visit, pictures: Pictures, isChecking: Bool) {
    self.board = board
    self.visit = visit
    self.pictures = pictures
    self.isChecking = isChecking
  }

  func toggle() { visit.isOpen ? close() : open() }

  func open() {
    // The screen with the pointer: that is where you are looking.
    let screens = NSScreen.screens
    guard !visit.isOpen,
      let screen = screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) })
        ?? screens.first
    else { return }
    takeDown()  // one that is still fading away
    visit.open()
    let parts = WindowParts(board, visit: visit, pictures: pictures, hub: hub)
    parts.close = { [weak self] in self?.close() }
    let panel = Self.makePanel(takesKeys: !isChecking)
    panel.ignoresMouseEvents = isChecking
    panel.delegate = self
    panel.onKey = { [weak self] in self?.press($0) ?? false }
    panel.setFrame(screen.frame, display: false)
    panel.contentView = Self.content(of: parts, on: screen)
    self.parts = parts
    self.panel = panel

    panel.alphaValue = 0
    panel.orderFrontRegardless()
    if !isChecking { panel.makeKey() }
    fade(panel, to: 1, in: 0.16)
  }

  func close() {
    guard visit.isOpen, let panel else { return }
    // A field hands over letters that are still being put together.
    panel.makeFirstResponder(nil)
    parts?.sight.end()
    visit.close()
    fade(panel, to: 0, in: 0.14) { [weak self] in
      // Unless it was opened again: then the old one is gone already.
      if self?.panel === panel { self?.takeDown() }
    }
  }

  /// Lets go of the window and every view in it.
  private func takeDown() {
    guard let panel else { return }
    panel.delegate = nil
    panel.onKey = nil
    panel.orderOut(nil)
    panel.contentView = nil
    self.panel = nil
    parts = nil
  }

  func windowDidResignKey(_ notification: Notification) { close() }

  private func fade(
    _ panel: Panel, to alpha: CGFloat, in seconds: Double,
    then done: @escaping @MainActor @Sendable () -> Void = {}
  ) {
    NSAnimationContext.runAnimationGroup {
      $0.duration = seconds
      panel.animator().alphaValue = alpha
    } completionHandler: {
      MainActor.assumeIsolated(done)
    }
  }

  // MARK: what is in it

  private static func makePanel(takesKeys: Bool) -> Panel {
    let panel = Panel(level: .statusBar, takesKeys: takesKeys)
    panel.hasShadow = false
    panel.title = "asyncPrompts"  // for VoiceOver
    return panel
  }

  /// Just above the Dock, or a small gap on a screen without one.
  static func floor(of screen: NSScreen) -> CGFloat {
    let dock = screen.visibleFrame.minY - screen.frame.minY
    return dock > 10 ? dock + 6 : 36
  }

  private static func content(of parts: WindowParts, on screen: NSScreen) -> NSView {
    let size = screen.frame.size
    let overlay = Overlay(
      desk: parts.board.desk, size: size, floor: floor(of: screen),
      left: max(0, screen.visibleFrame.minX - screen.frame.minX))
    let cards = NSHostingView(rootView: overlay.environment(parts))
    cards.sizingOptions = []
    let root = NSView(frame: NSRect(origin: .zero, size: size))
    for view in backdrop + [cards] {
      view.frame = root.bounds
      root.addSubview(view)
    }
    return root
  }

  /// The desktop, softened and dimmed; or a solid sheet with "Reduce transparency".
  private static var backdrop: [NSView] {
    let isSolid = NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency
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
    let field = (panel?.firstResponder as? NSTextView).flatMap { $0.isEditable ? $0 : nil }
    let meaning = WindowKey(
      Self.key(event), command: event.modifierFlags.contains(.command), isRepeat: event.isARepeat,
      typing: field != nil, composing: field?.hasMarkedText() == true)
    switch meaning {
    case .close: close()
    case .send: Task { await board.sendInUse() }
    case .newLine: field?.insertNewlineIgnoringFieldEditor(nil)
    case .ignored: break
    case .passedOn: return false
    }
    return true
  }

  private static func key(_ event: NSEvent) -> WindowKey.Key {
    switch Int(event.keyCode) {
    case kVK_Escape: .escape
    case kVK_Return, kVK_ANSI_KeypadEnter: .enter
    case kVK_UpArrow, kVK_DownArrow, kVK_LeftArrow, kVK_RightArrow: .arrow
    default: .other
    }
  }
}
