import AppKit
import DeskCore

final class AppDelegate: NSObject, NSApplicationDelegate {
  /// Over the menu bar's level, so a full-screen app doesn't cover it.
  let tab = Panel(level: NSWindow.Level(NSWindow.Level.statusBar.rawValue + 1))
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
  private static let tabPlace = "tabPlace"
  private static let shade = "shade"
  private static let answerPlace = "answerPlace"
  private static let tabInCaptures = "tabInCaptures"
  /// Where you dragged the tab; nil until you do.
  private var tabPlace = UserDefaults.standard.string(forKey: tabPlace).flatMap(TabPlace.init)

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
    let answerPlace = UserDefaults.standard.string(forKey: Self.answerPlace)
      .flatMap(AnswerPlace.init)
    board = Board(
      desk, hub: link, arrangement: arrangement ?? .stack, answerPlace: answerPlace ?? .below
    ) { page in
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
    board.onAnswerPlace = {
      UserDefaults.standard.set($0.rawValue, forKey: Self.answerPlace)
    }
    visit.onLeave = { [weak window, pictures] in
      window?.takeDown()
      pictures.clear()
    }
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.mainMenu = mainMenu()
    tab.contentView = tabView
    tab.hasShadow = true
    showInCaptures(UserDefaults.standard.bool(forKey: Self.tabInCaptures))
    tabView.onClick = { [weak self] in self?.toggleWindow() }
    tabView.onResize = { [weak self] in self?.placeTab() }
    tabView.onDrag = { [weak self] in self?.dragTab(to: $0, grabbedAt: $1) }
    tabView.onDrop = { [weak self] in self?.dropTab() }
    window.onOpen = { [weak self] _ in self?.showTab() }
    tabView.onMenu = { [weak self] in self?.connect() }
    tabView.onShade = { [weak self] in self?.choose($0) }
    tabView.onCaptures = { [weak self] in
      UserDefaults.standard.set($0, forKey: Self.tabInCaptures)
      self?.showInCaptures($0)
    }
    tabView.onLook = { [weak self] in self?.window.shadeChanged() }
    window.chooseShade = { [weak self] in self?.choose($0) }
    // A check must see the same on every Mac.
    show(UserDefaults.standard.string(forKey: Self.shade).flatMap(Shade.init)
      ?? (isChecking ? .light : .mac))
    hotKey = HotKey(claim: !isChecking) { [weak self] in self?.toggleWindow() }
    model.onChange = { [weak self] in self?.show($0) }
    model.onEvent = { [weak self] in self?.visit.apply($0) }
    show(model.status)
    placeTab()
    showTab()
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

  /// On the main screen, where you dragged it.
  private func placeTab() {
    guard let room = NSScreen.screens.first?.visibleFrame else { return }
    tabView.edge = tabPlace?.edge ?? .right
    tab.setFrame(TabPlace.frame(tabPlace, tabView.size, in: room), display: true)
    tab.invalidateShadow()
  }

  private func dragTab(to pointer: NSPoint, grabbedAt grabbed: NSPoint) {
    guard let room = NSScreen.screens.first?.visibleFrame else { return }
    tabPlace = .dragged(from: tabPlace, to: pointer, grabbedAt: grabbed, tabView.size, in: room)
    placeTab()
  }

  private func choose(_ shade: Shade) {
    UserDefaults.standard.set(shade.rawValue, forKey: Self.shade)
    show(shade)
  }

  private func show(_ shade: Shade) {
    tabView.shade = shade
    NSApp.appearance =
      switch shade {
      case .mac: nil
      case .light: NSAppearance(named: .aqua)
      case .dark: NSAppearance(named: .darkAqua)
      }
  }

  /// Whether screenshots, recordings and shared screens show the tab. You always see it.
  private func showInCaptures(_ isShown: Bool) {
    tabView.isInCaptures = isShown
    tab.sharingType = isShown ? .readOnly : .none
  }

  private func dropTab() {
    UserDefaults.standard.set(tabPlace?.text, forKey: Self.tabPlace)
    showTab()
  }

  /// Only the right edge is free while the cards are open: elsewhere the tab would
  /// lie on them, on the icons or on the keys. A click there closes the cards too.
  private func showTab() {
    let isInTheWay = visit.isOpen && tabView.edge != .right
    tab.alphaValue = isInTheWay ? 0 : window.opacity
    tab.ignoresMouseEvents = isInTheWay
  }
}
