import AppKit

/// A window that never activates the app, so the app you work in stays in front.
final class Panel: NSPanel {
  /// Whether you can type in it. The app you work in is still the active one.
  var takesKeys = false
  /// Looks at each key press first; true when it was meant for the window itself.
  var onKey: ((NSEvent) -> Bool)?

  override var canBecomeKey: Bool { takesKeys }
  override var canBecomeMain: Bool { false }

  init(level: NSWindow.Level) {
    super.init(
      contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered,
      defer: true)
    self.level = level
    collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    isOpaque = false
    backgroundColor = .clear
    hidesOnDeactivate = false
    isReleasedWhenClosed = false
    animationBehavior = .none
  }

  /// The list of cards: the outermost scroll view.
  var list: NSScrollView? {
    func find(in view: NSView) -> NSScrollView? {
      (view as? NSScrollView) ?? view.subviews.lazy.compactMap(find).first
    }
    return contentView.flatMap(find)
  }

  override func sendEvent(_ event: NSEvent) {
    if event.type == .keyDown, onKey?(event) == true { return }
    super.sendEvent(event)
  }
}
