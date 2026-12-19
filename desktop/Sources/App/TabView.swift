import AppKit

/// The one thing on screen at rest. Plain drawing and no timers, so it costs nothing.
final class TabView: NSView {
  var status = TabStatus() {
    didSet {
      guard status != oldValue else { return }
      onResize?()
      needsDisplay = true
    }
  }
  var onClick: (() -> Void)?
  var onResize: (() -> Void)?

  private var text: NSAttributedString? {
    status.number.map {
      NSAttributedString(
        string: "\($0)",
        attributes: [
          .font: NSFont.monospacedDigitSystemFont(ofSize: 14, weight: .semibold),
          .foregroundColor: NSColor(white: 0.11, alpha: 1),
        ])
    }
  }

  var size: NSSize {
    NSSize(width: text.map { 46 + $0.size().width } ?? 40, height: 36)
  }

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) { onClick?() }

  /// Made on each right-click, so its first line is never out of date.
  override func menu(for event: NSEvent) -> NSMenu? {
    let menu = NSMenu()
    if let note = status.note {
      menu.addItem(withTitle: note, action: nil, keyEquivalent: "")
      menu.addItem(.separator())
    }
    menu.addItem(
      withTitle: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
    return menu
  }

  override func draw(_ dirtyRect: NSRect) {
    let text = text
    // Flush with the screen's edge: the right corners fall outside the window.
    let box = NSBezierPath(
      roundedRect: NSRect(x: 0.5, y: 0.5, width: bounds.width + 12, height: bounds.height - 1),
      xRadius: 10, yRadius: 10)
    NSColor(red: 0.984, green: 0.98, blue: 0.969, alpha: text == nil ? 0.7 : 1).setFill()
    box.fill()
    NSColor(white: 0, alpha: 0.12).setStroke()
    box.stroke()
    drawIcon(text == nil ? .gray : NSColor(red: 0.17, green: 0.27, blue: 0.78, alpha: 1))
    if let text { text.draw(at: NSPoint(x: 34, y: (bounds.height - text.size().height) / 2)) }
  }

  /// A card with two more behind it.
  private func drawIcon(_ color: NSColor) {
    let icon = NSBezierPath(
      roundedRect: NSRect(x: 12, y: 10, width: 15, height: 9.5), xRadius: 2, yRadius: 2)
    for (x, y, width) in [(14.0, 22.5, 11.0), (16.0, 25.5, 7.0)] {
      icon.move(to: NSPoint(x: x, y: y))
      icon.line(to: NSPoint(x: x + width, y: y))
    }
    icon.lineWidth = 1.6
    icon.lineCapStyle = .round
    color.setStroke()
    icon.stroke()
  }

  override func isAccessibilityElement() -> Bool { true }
  override func accessibilityRole() -> NSAccessibility.Role? { .button }
  override func accessibilityLabel() -> String? { "asyncPrompts: \(status.spoken)" }
  override func accessibilityPerformPress() -> Bool {
    onClick?()
    return true
  }
}
