import AppKit
import DeskCore

/// `--check`, for scripts/desktop-check.test.ts: does what a line on standard
/// input says, through the same functions as the buttons and keys, and prints
/// what came of it. main.swift allows it only for a hub in a temporary folder.
/// The app quits when its input ends.
final class CheckRun {
  private struct Order: Decodable {
    var `do`: String
    var card = ""
    var text = ""
    var picture: PictureOrder?
    var mouse: MouseOrder?

    enum CodingKeys: CodingKey { case `do`, card, text, picture, mouse }
    init(from decoder: any Decoder) throws {
      let from = try decoder.container(keyedBy: CodingKeys.self)
      `do` = try from.decode(String.self, forKey: .do)
      card = try from.decodeIfPresent(String.self, forKey: .card) ?? ""
      text = try from.decodeIfPresent(String.self, forKey: .text) ?? ""
      picture = try from.decodeIfPresent(PictureOrder.self, forKey: .picture)
      mouse = try from.decodeIfPresent(MouseOrder.self, forKey: .mouse)
    }
  }

  /// A click on the list, at a pixel of its `live` picture.
  private struct MouseOrder: Decodable {
    var x: CGFloat
    var y: CGFloat
    /// 0 only points there; 2 is the second click of a double-click.
    var click: Int
  }

  private let app: AppDelegate
  private var board: Board { app.board }
  private var desk: Desk { app.board.desk }

  /// How often the hub has sent cards.
  private var cardsHeard = 0
  /// The view under the pointer of the last order.
  private weak var pointed: NSView?

  private init(_ app: AppDelegate) {
    self.app = app
    let hear = app.model.onEvent
    app.model.onEvent = { [weak self] event in
      switch event {
      case .cards, .card: self?.cardsHeard += 1
      default: break
      }
      hear?(event)
    }
  }

  static func start(_ app: AppDelegate) {
    let run = CheckRun(app)
    Task {
      do {
        for try await line in FileHandle.standardInput.bytes.lines {
          let order = try JSONDecoder().decode(Order.self, from: Data(line.utf8))
          say("done " + (try await run.follow(order)))
        }
      } catch {
        say("failed \(error)")
      }
      NSApp.terminate(nil)
    }
  }

  /// One line for the script. True, as if it had been done.
  @discardableResult static func say(_ line: String) -> Bool {
    print(line)
    fflush(stdout)
    return true
  }

  private func follow(_ order: Order) async throws -> String {
    let item = (desk.needs + desk.working + desk.resolved).first { $0.id == order.card }
    switch (order.do, item) {
    case ("open", _): return try await open()
    case ("click", _): _ = app.tabView.accessibilityPerformPress()
    case ("shortcut", _): return "\(HotKey.pretend())"
    case ("show", _):
      if let project = desk.projects.first(where: { $0.name == order.text }) {
        app.visit.show(project.key)
      }
    case ("move the Dock", _):
      app.window.findPlace = { [find = app.window.findPlace] in
        var place = find()
        place?.floor += 50
        return place
      }
    case ("filter", _): desk.filter = Set(order.text.compactMap(\.wholeNumberValue))
    case ("key", _): return "\(press(order.text))"
    case ("mouse", _): return "\(order.mouse.map(press) ?? false)"
    case ("wheel", _):
      return "\(wheel(by: Int32(order.text) ?? 0, inCard: !order.card.isEmpty))"
    case ("picture", _):
      guard let picture = order.picture, let parts = app.window.parts else { return "none" }
      return picture.draw(parts, in: app.window.panel) ?? "none"
    case ("state", _): return try state()
    case ("focus", _): return "\(focus(hint: order.text))"
    case ("pick", let item?):
      if let verdict = Verdict(rawValue: order.text) {
        board.pick(verdict, on: item)
      } else {
        board.pick(order.text, on: item)
      }
    case ("write", let item?): board.write(order.text, on: item)
    case ("other", let item?): board.writeOther(order.text, on: item)
    case ("send", let item?): await board.send(item.id)
    case ("agree", let item?): await board.agree(item.id)
    case ("keep open", let item?): await board.keepOpen(item.id)
    case ("fold", let item?): board.fold(item.id)
    case ("details", let item?): board.foldDetails(item.id)
    case ("earlier", let item?): board.showEarlier(item.id)
    case ("web page", let item?): await board.openWebPage(from: item.id)
    default: return "unknown"
    }
    return "ok"
  }

  /// Presses the tab, and says how many milliseconds passed until a card was
  /// handed to the screen.
  private func open() async throws -> String {
    let asked = ContinuousClock.now
    _ = app.tabView.accessibilityPerformPress()
    while desk.onScreen.isEmpty, .now - asked < .seconds(10) {
      try await Task.sleep(for: .milliseconds(1))
    }
    CATransaction.flush()
    return String(format: "%.0f", (.now - asked) / .milliseconds(1))
  }

  // MARK: keys, given to the app's own window only

  private func press(_ name: String) -> Bool {
    let keys: [String: (code: UInt16, letters: String)] = [
      "return": (36, "\r"), "escape": (53, "\u{1b}"), "up": (126, "\u{f700}"),
      "down": (125, "\u{f701}"), "page up": (116, "\u{f72c}"), "page down": (121, "\u{f72d}"),
      "x": (7, "x"),
    ]
    let isCommand = name.hasPrefix("command ")
    guard let panel = app.window.panel,
      let key = keys[isCommand ? String(name.dropFirst(8)) : name],
      let event = NSEvent.keyEvent(
        with: .keyDown, location: .zero, modifierFlags: isCommand ? .command : [], timestamp: 0,
        windowNumber: panel.windowNumber, context: nil, characters: key.letters,
        charactersIgnoringModifiers: key.letters, isARepeat: false, keyCode: key.code)
    else { return false }
    panel.sendEvent(event)
    return true
  }

  /// Waits in the app's own queue like a click of the person, whose pointer
  /// stays where it is. A move goes straight to the view there and the one before:
  /// macOS tells a window only of the real pointer.
  private func press(_ mouse: MouseOrder) -> Bool {
    guard let panel = app.window.panel, let cards = panel.list?.documentView else { return false }
    let scale = panel.backingScaleFactor
    let place = cards.convert(NSPoint(x: mouse.x / scale, y: mouse.y / scale), to: nil)
    panel.pointer = place
    let isClick = mouse.click > 0
    let types: [NSEvent.EventType] = isClick ? [.leftMouseDown, .leftMouseUp] : [.mouseMoved]
    for type in types {
      guard
        let event = NSEvent.mouseEvent(
          with: type, location: place, modifierFlags: [],
          timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber,
          context: nil, eventNumber: 0, clickCount: mouse.click, pressure: 1)
      else { return false }
      if isClick { NSApp.postEvent(event, atStart: false) } else { point(with: event, in: panel) }
    }
    return true
  }

  private func point(with event: NSEvent, in panel: NSPanel) {
    let content = panel.contentView
    let before = pointed
    pointed = content?.hitTest(
      content?.superview?.convert(event.locationInWindow, from: nil) ?? event.locationInWindow)
    if before !== pointed { before?.mouseMoved(with: event) }
    pointed?.mouseMoved(with: event)
  }

  /// Turns the mouse wheel over the list, or over the text of the first card in
  /// it, down by so many points. Nothing else hears of it.
  private func wheel(by points: Int32, inCard: Bool) -> Bool {
    let list = app.window.panel?.list
    guard let view = inCard ? list?.documentView.flatMap(Panel.scroller) : list,
      let turn = CGEvent(
        scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: -points, wheel2: 0,
        wheel3: 0),
      let event = NSEvent(cgEvent: turn)
    else { return false }
    view.scrollWheel(with: event)
    return true
  }

  /// Puts the cursor in the first field that shows this hint.
  private func focus(hint: String) -> Bool {
    func find(in view: NSView) -> NSTextField? {
      if let field = view as? NSTextField, field.isEditable, field.accessibilityHint(is: hint) {
        return field
      }
      return view.subviews.lazy.compactMap(find).first
    }
    guard let panel = app.window.panel, let field = panel.contentView.flatMap(find) else {
      return false
    }
    return panel.makeFirstResponder(field)
  }

  // MARK: what the app knows and costs

  private struct State: Encodable {
    var isOpen: Bool
    var isVisible: Bool
    /// The window's number, also while it is kept out of sight.
    var window: Int?
    var project: String?
    var headline: [String]
    /// The cards in the list, by the title of their section.
    var sections: [String: [String]]
    /// The one Command+Return would send.
    var marked: String?
    var hasCursor: Bool
    var cardsHeard: Int
    /// How far down the list is, in points.
    var scrolled: Double
    /// The address in the box beside the pointer.
    var namedLink: String?
    /// How many pictures of the cards the app holds.
    var pictures: Int
    var needs: [String]
    var working: [String]
    var resolved: [String]
    var onScreen: [String]
    var whole: [String]
    var drafts: [String: Draft]
    var errors: [String: String]
    var webTrouble: [String: String]
    /// Memory in MB, as Activity Monitor counts it, and processor time in seconds.
    var memory: Double
    var processor: Double
  }

  private func state() throws -> String {
    let headline = Headline(desk, hub: app.window.hub, isLoaded: app.visit.isLoaded)
    let cards = desk.needs + desk.working + desk.resolved
    let state = State(
      isOpen: app.visit.isOpen, isVisible: app.window.panel?.isVisible == true,
      window: app.window.panel?.windowNumber,
      project: desk.projects.first { $0.key == desk.current }?.name,
      headline: [headline.title, headline.note, headline.instead].compactMap { $0 },
      sections: Dictionary(
        uniqueKeysWithValues: board.sections.map { ($0.title, $0.items.map(\.id)) }),
      marked: board.marked, hasCursor: app.window.panel?.firstResponder is NSTextView,
      cardsHeard: cardsHeard,
      scrolled: Double(app.window.panel?.list?.contentView.bounds.minY ?? 0),
      namedLink: app.window.parts?.namedLink?.url.absoluteString,
      pictures: app.window.parts?.pictures.held ?? 0,
      needs: desk.needs.map(\.id), working: desk.working.map(\.id),
      resolved: desk.resolved.map(\.id), onScreen: desk.onScreen.sorted(),
      whole: cards.filter { !$0.isBrief }.map(\.id),
      drafts: Dictionary(uniqueKeysWithValues: cards.map { ($0.id, desk[draft: $0.id]) })
        .filter { !$0.value.isEmpty },
      errors: desk.errors, webTrouble: board.webTrouble, memory: Self.memory,
      processor: Self.processor)
    return String(decoding: try JSONEncoder().encode(state), as: UTF8.self)
  }

  private static var memory: Double {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(
      MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
    let result = withUnsafeMutablePointer(to: &info) {
      $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
      }
    }
    return result == KERN_SUCCESS ? Double(info.phys_footprint) / 1_048_576 : -1
  }

  private static var processor: Double {
    var used = rusage()
    getrusage(RUSAGE_SELF, &used)
    let seconds = used.ru_utime.tv_sec + used.ru_stime.tv_sec
    return Double(seconds) + Double(used.ru_utime.tv_usec + used.ru_stime.tv_usec) / 1e6
  }
}

extension NSTextField {
  fileprivate func accessibilityHint(is hint: String) -> Bool {
    placeholderString == hint || placeholderAttributedString?.string == hint
  }
}
