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

    enum CodingKeys: CodingKey { case `do`, card, text, picture }
    init(from decoder: any Decoder) throws {
      let from = try decoder.container(keyedBy: CodingKeys.self)
      `do` = try from.decode(String.self, forKey: .do)
      card = try from.decodeIfPresent(String.self, forKey: .card) ?? ""
      text = try from.decodeIfPresent(String.self, forKey: .text) ?? ""
      picture = try from.decodeIfPresent(PictureOrder.self, forKey: .picture)
    }
  }

  private let app: AppDelegate
  private var board: Board { app.board }
  private var desk: Desk { app.board.desk }

  private init(_ app: AppDelegate) { self.app = app }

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
    case ("filter", _): desk.filter = Set(order.text.compactMap(\.wholeNumberValue))
    case ("key", _): return "\(press(order.text))"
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
      "return": (36, "\r"), "escape": (53, "\u{1b}"), "down": (125, "\u{f701}"), "x": (7, "x"),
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
    var hasWindow: Bool
    var project: String?
    var headline: [String]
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
      isOpen: app.visit.isOpen, hasWindow: app.window.panel != nil,
      project: desk.projects.first { $0.key == desk.current }?.name,
      headline: [headline.title, headline.note, headline.instead].compactMap { $0 },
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
