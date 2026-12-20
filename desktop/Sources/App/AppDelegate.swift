import AppKit
import DeskCore

final class AppDelegate: NSObject, NSApplicationDelegate {
  /// Over the menu bar's level, so a full-screen app doesn't cover it.
  private let tab = Panel(level: NSWindow.Level(NSWindow.Level.statusBar.rawValue + 1))
  private let tabView = TabView()
  private let model = TabModel(socket: socketPath)

  func applicationDidFinishLaunching(_ notification: Notification) {
    tab.contentView = tabView
    tab.hasShadow = true
    tabView.onResize = { [weak self] in self?.placeTab() }
    tabView.onMenu = { [weak self] in self?.connect() }
    model.onChange = { [weak self] in self?.show($0) }
    show(model.status)
    placeTab()
    tab.orderFrontRegardless()
    NotificationCenter.default.addObserver(
      self, selector: #selector(placeTab),
      name: NSApplication.didChangeScreenParametersNotification, object: nil)
    NSWorkspace.shared.notificationCenter.addObserver(
      self, selector: #selector(connect), name: NSWorkspace.didWakeNotification, object: nil)
    connect()
  }

  /// A change in the hub's folder does this too. Asked again on waking and when
  /// the menu opens, for what went unnoticed, such as a folder that was missing.
  @objc private func connect() { model.start() }

  private func show(_ status: TabStatus) {
    tabView.status = status
    // For scripts/desktop-check.test.ts: what the tab shows, without looking at the screen.
    if CommandLine.arguments.contains("--print-state") {
      print("tab \(status.number.map(String.init) ?? "faded"): \(status.spoken)")
      fflush(stdout)
    }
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
}
