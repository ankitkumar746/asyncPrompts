import AppKit

final class AppDelegate: NSObject, NSApplicationDelegate {
  /// Over the menu bar's level, so a full-screen app doesn't cover it.
  private let tab = Panel(level: NSWindow.Level(NSWindow.Level.statusBar.rawValue + 1))
  private let tabView = TabView()
  private var hotKey: HotKey?

  func applicationDidFinishLaunching(_ notification: Notification) {
    tab.contentView = tabView
    tab.hasShadow = true
    tabView.onClick = { [weak self] in self?.toggle() }
    tabView.onResize = { [weak self] in self?.placeTab() }
    placeTab()
    tab.orderFrontRegardless()
    hotKey = HotKey { [weak self] in self?.toggle() }
    NotificationCenter.default.addObserver(
      self, selector: #selector(placeTab),
      name: NSApplication.didChangeScreenParametersNotification, object: nil)
  }

  /// At the right edge of the main screen, a little under the menu bar.
  @objc private func placeTab() {
    guard let screen = NSScreen.screens.first else { return }
    let size = tabView.size
    tab.setFrame(
      NSRect(
        x: screen.frame.maxX - size.width, y: screen.visibleFrame.maxY - 36 - size.height,
        width: size.width, height: size.height), display: true)
  }

  /// Will show and hide the cards.
  private func toggle() {}
}
