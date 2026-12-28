import AppKit
import DeskCore

/// The one thing on screen at rest. Plain drawing and no timers, so it costs nothing.
final class TabView: NSView {
  var status = TabStatus() {
    didSet {
      guard status != oldValue else { return }
      onResize?()
      needsDisplay = true
    }
  }
  var onResize: (() -> Void)?
  var onMenu: (() -> Void)?
  var onClick: (() -> Void)?
  /// Follows the pointer while you drag the tab: where it is on the screen, and
  /// where in the tab you took hold of it.
  var onDrag: ((_ pointer: NSPoint, _ grabbed: NSPoint) -> Void)?
  var onDrop: (() -> Void)?
  /// The edge it lies at: there it has no round corners.
  var edge = TabPlace.Edge.right { didSet { if edge != oldValue { needsDisplay = true } } }
  /// Asked, not taken from the event: that counts from the window, which moves too.
  var findPointer: () -> NSPoint = { NSEvent.mouseLocation }
  private var press: TabPress?
  private var grabbed = NSPoint.zero
  private let login: LoginSwitch
  /// Light or dark cards: what you chose, and what to do when you choose.
  var shade = Shade.mac
  var onShade: ((Shade) -> Void)?
  /// Whether screenshots, recordings and shared screens show the tab.
  var isInCaptures = false
  var onCaptures: ((Bool) -> Void)?
  /// The Mac, or the app by your choice, turned light or dark.
  var onLook: (() -> Void)?

  init(login: LoginSwitch) {
    self.login = login
    super.init(frame: .zero)
  }
  required init?(coder: NSCoder) { nil }

  private var text: NSAttributedString? {
    status.number.map {
      NSAttributedString(
        string: "\($0)",
        attributes: [
          .font: NSFont.monospacedDigitSystemFont(ofSize: 14, weight: .semibold),
          .foregroundColor: NSColor(Type.ink),
        ])
    }
  }

  var size: NSSize {
    NSSize(width: text.map { 46 + $0.size().width } ?? 40, height: 36)
  }

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) {
    press = TabPress(at: findPointer())
    grabbed = event.locationInWindow
  }
  override func mouseDragged(with event: NSEvent) {
    let pointer = findPointer()
    if press?.moves(to: pointer) == true { onDrag?(pointer, grabbed) }
  }
  override func mouseUp(with event: NSEvent) {
    guard let press else { return }
    self.press = nil
    press.isClick ? onClick?() : onDrop?()
  }

  override func menu(for event: NSEvent) -> NSMenu? { makeMenu() }

  /// Made each time it opens, so its first line is never out of date.
  func makeMenu() -> NSMenu {
    onMenu?()
    let menu = NSMenu()
    if let note = status.note {
      menu.addItem(withTitle: note, action: nil, keyEquivalent: "")
      menu.addItem(.separator())
    }
    let opens = menu.addItem(withTitle: login.title, action: #selector(pressLogin), keyEquivalent: "")
    opens.target = self
    opens.state = login.isOn ? .on : .off
    let captures = menu.addItem(
      withTitle: "Show icon in screenshots and recordings", action: #selector(pressCaptures),
      keyEquivalent: "")
    captures.target = self
    captures.state = isInCaptures ? .on : .off
    let shades = NSMenu()
    for shade in Shade.allCases {
      let line = shades.addItem(
        withTitle: shade.title, action: #selector(pressShade), keyEquivalent: "")
      line.target = self
      line.representedObject = shade.rawValue
      line.state = shade == self.shade ? .on : .off
    }
    menu.addItem(withTitle: "Light or dark", action: nil, keyEquivalent: "").submenu = shades
    menu.addItem(.separator())
    menu.addItem(
      withTitle: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
    return menu
  }

  @objc private func pressLogin() { login.press() }
  @objc private func pressCaptures() { onCaptures?(!isInCaptures) }
  @objc private func pressShade(_ line: NSMenuItem) {
    (line.representedObject as? String).flatMap(Shade.init).map { onShade?($0) }
  }

  /// The tab is always there, so it is the one that hears of it.
  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    needsDisplay = true
    onLook?()
  }

  override func draw(_ dirtyRect: NSRect) {
    let text = text
    // Flush with the screen's edge: the corners there fall outside the window.
    var shape = bounds.insetBy(dx: 0.5, dy: 0.5)
    switch edge {
    case .left: shape = shape.offsetBy(dx: -12, dy: 0).union(shape)
    case .right: shape = shape.offsetBy(dx: 12, dy: 0).union(shape)
    case .top: shape = shape.offsetBy(dx: 0, dy: 12).union(shape)
    case .bottom: shape = shape.offsetBy(dx: 0, dy: -12).union(shape)
    }
    let box = NSBezierPath(roundedRect: shape, xRadius: 10, yRadius: 10)
    NSColor(Type.paper).withAlphaComponent(text == nil ? 0.7 : 1).setFill()
    box.fill()
    Type.pair(NSColor(white: 0, alpha: 0.12), NSColor(white: 1, alpha: 0.2)).setStroke()
    box.stroke()
    drawIcon(text == nil ? .gray : NSColor(Type.blue))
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
    return onClick != nil
  }
  override func accessibilityPerformShowMenu() -> Bool {
    makeMenu().popUp(positioning: nil, at: .zero, in: self)
    return true
  }
}
