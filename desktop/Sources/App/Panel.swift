import AppKit

/// A window that never activates the app, so the app you work in stays in front.
final class Panel: NSPanel {
  /// Whether you can type in it. The app you work in is still the active one.
  private let takesKeys: Bool
  /// Looks at each key press first; true when it was meant for the window itself.
  var onKey: ((NSEvent) -> Bool)?

  override var canBecomeKey: Bool { takesKeys }
  override var canBecomeMain: Bool { false }

  init(level: NSWindow.Level, takesKeys: Bool = false) {
    self.takesKeys = takesKeys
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

  override func sendEvent(_ event: NSEvent) {
    if event.type == .keyDown, onKey?(event) == true { return }
    super.sendEvent(event)
  }
}
