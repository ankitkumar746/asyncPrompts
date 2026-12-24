import AppKit
import DeskCore

final class AppDelegate: NSObject, NSApplicationDelegate {
  /// Over the menu bar's level, so a full-screen app doesn't cover it.
  private let tab = Panel(level: NSWindow.Level(NSWindow.Level.statusBar.rawValue + 1))
  let tabView: TabView
  /// Holds the app's one connection to the hub; the cards use it too.
  let model: TabModel
  let board: Board
  let visit: Visit
  let window: CardsWindow
  let pictures: Pictures
  private var hotKey: HotKey?
  /// The app's own check, which tells it what to do (see `CheckRun`).
  private let isChecking: Bool

  private static let lastProject = "lastProject"
  private static let arrangement = "arrangement"
  private static let seenReplies = "seenReplies"

  init(isChecking: Bool) {
    self.isChecking = isChecking
    tabView = TabView(login: LoginSwitch(isChecking ? PretendLoginItems() : MacLoginItems()))
    model = TabModel(socket: socketPath)
    let link = model.link
    // In the sandbox this is the app's own private folder.
    let drafts = URL.applicationSupportDirectory.appending(path: "asyncPrompts/drafts.json")
    let desk = Desk(hub: link, drafts: Drafts(file: drafts))
    let arrangement = UserDefaults.standard.string(forKey: Self.arrangement)
      .flatMap(Arrangement.init)
    board = Board(desk, hub: link, arrangement: arrangement ?? .stack) { page in
      isChecking ? CheckRun.say("browser \(page.absoluteString)") : NSWorkspace.shared.open(page)
    }
    visit = Visit(board, last: UserDefaults.standard.string(forKey: Self.lastProject)) { project in
      link.open(project)
      if let project, project != Desk.all {
        UserDefaults.standard.set(project, forKey: Self.lastProject)
      }
    }
    pictures = Pictures(hub: link)
    window = CardsWindow(board, visit: visit, pictures: pictures, isChecking: isChecking)
    super.init()
    desk.seen = UserDefaults.standard.dictionary(forKey: Self.seenReplies) as? [String: Int] ?? [:]
    desk.onSeen = { UserDefaults.standard.set($0, forKey: Self.seenReplies) }
    board.onArrange = { UserDefaults.standard.set($0.rawValue, forKey: Self.arrangement) }
    visit.onLeave = { [weak window, pictures] in
      window?.takeDown()
      pictures.clear()
    }
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.mainMenu = mainMenu()
    tab.contentView = tabView
    tab.hasShadow = true
    tabView.onClick = { [weak self] in self?.toggleWindow() }
    tabView.onResize = { [weak self] in self?.placeTab() }
    tabView.onMenu = { [weak self] in self?.connect() }
    hotKey = HotKey(claim: !isChecking) { [weak self] in self?.toggleWindow() }
    model.onChange = { [weak self] in self?.show($0) }
    model.onEvent = { [weak self] in self?.visit.apply($0) }
    show(model.status)
    placeTab()
    tab.alphaValue = window.opacity
    tab.orderFrontRegardless()
    NotificationCenter.default.addObserver(
      self, selector: #selector(screensChanged),
      name: NSApplication.didChangeScreenParametersNotification, object: nil)
    NSWorkspace.shared.notificationCenter.addObserver(
      self, selector: #selector(connect), name: NSWorkspace.didWakeNotification, object: nil)
    connect()
    if isChecking { CheckRun.start(self) }
  }

  func applicationWillTerminate(_ notification: Notification) {
    window.close()
    // Else its private pasteboard would outlive the app.
    window.takeDown()
    board.desk.drafts.save()
  }

  /// A change in the hub's folder does this too. Asked again on waking and when
  /// the menu or the window opens, for what went unnoticed, such as a folder
  /// that was missing.
  @objc private func connect() { model.start() }

  private func toggleWindow() {
    connect()
    window.toggle()
  }

  private func show(_ status: TabStatus) {
    tabView.status = status
    window.hub = status.hub
    // For scripts/desktop-check.test.ts: what the tab shows, without looking at the screen.
    if CommandLine.arguments.contains("--print-state") {
      print("tab \(status.number.map(String.init) ?? "faded"): \(status.spoken)")
      fflush(stdout)
    }
  }

  /// The window was made for the screens as they were.
  @objc private func screensChanged() {
    window.close()
    placeTab()
  }

  /// At the right edge of the main screen, a little under the menu bar.
  private func placeTab() {
    guard let screen = NSScreen.screens.first else { return }
    let size = tabView.size
    tab.setFrame(
      NSRect(
        x: screen.frame.maxX - size.width, y: screen.visibleFrame.maxY - 36 - size.height,
        width: size.width, height: size.height), display: true)
  }
}
