import AppKit

/// A window that never activates the app, so the app you work in stays in front.
final class Panel: NSPanel {
  /// Whether you can type in it. The app you work in is still the active one.
  var takesKeys = false
  /// Looks at each key press first; true when it was meant for the window itself.
  var onKey: ((NSEvent) -> Bool)?
  /// The same for the mouse wheel and for swipes.
  var onSwipe: ((NSEvent) -> Bool)?
  /// Told of each click before anything else is.
  var onClick: (() -> Void)?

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

  /// The list of cards, or the front card's text: the outermost scroll view.
  var list: NSScrollView? {
    func find(in view: NSView) -> NSScrollView? {
      (view as? NSScrollView) ?? view.subviews.lazy.compactMap(find).first
    }
    return contentView.flatMap(find)
  }

  override func sendEvent(_ event: NSEvent) {
    switch event.type {
    case .keyDown where onKey?(event) == true: return
    case .scrollWheel where onSwipe?(event) == true: return
    case .leftMouseDown: onClick?()
    default: break
    }
    super.sendEvent(event)
  }
}
