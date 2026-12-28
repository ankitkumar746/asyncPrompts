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
    var swipe: SwipeOrder?
    var moments: [Double]?

    enum CodingKeys: CodingKey { case `do`, card, text, picture, mouse, swipe, moments }
    init(from decoder: any Decoder) throws {
      let from = try decoder.container(keyedBy: CodingKeys.self)
      `do` = try from.decode(String.self, forKey: .do)
      card = try from.decodeIfPresent(String.self, forKey: .card) ?? ""
      text = try from.decodeIfPresent(String.self, forKey: .text) ?? ""
      picture = try from.decodeIfPresent(PictureOrder.self, forKey: .picture)
      mouse = try from.decodeIfPresent(MouseOrder.self, forKey: .mouse)
      swipe = try from.decodeIfPresent(SwipeOrder.self, forKey: .swipe)
      moments = try from.decodeIfPresent([Double].self, forKey: .moments)
    }
  }

  /// A click on the list, at a pixel of its `live` picture; or in the window, at
  /// a point from its upper left corner.
  private struct MouseOrder: Decodable {
    var inWindow: Bool?
    var x: CGFloat
    var y: CGFloat
    /// 0 only points there; 2 is the second click of a double-click.
    var click: Int
    /// How far the button is held down and dragged to the right.
    var drag: CGFloat?
  }

  private let app: AppDelegate
  private var board: Board { app.board }
  private var desk: Desk { app.board.desk }

  /// How often the hub has sent cards.
  private var cardsHeard = 0
  private var frames: FrameCount?
  private var moves: MoveWatch?
  private var memory: MemoryWatch?
  /// Most checks of the list are about open cards: each one that waits is opened
  /// as it comes, once. One that comes back counts as new.
  private var opensAll = false
  private var opened: (project: String?, cards: Set<String>) = (nil, [])
  /// As the app itself does it.
  private let findPlace: () -> CardsWindow.Place?
  /// The view under the pointer of the last order.
  private weak var pointed: NSView?

  private init(_ app: AppDelegate) {
    self.app = app
    findPlace = app.window.findPlace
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

  private func openNew() {
    guard opensAll else { return }
    if opened.project != desk.current { opened = (desk.current, []) }
    let waiting = Set(desk.needs.map(\.id))
    opened.cards.formIntersection(waiting)
    for id in waiting.subtracting(opened.cards) {
      if let item = desk.needs.first(where: { $0.id == id }), !board.isUnfolded(item) {
        board.fold(id)
      }
      opened.cards.insert(id)
    }
  }

  private func follow(_ order: Order) async throws -> String {
    openNew()
    let item = (desk.needs + desk.working + desk.resolved).first { $0.id == order.card }
    switch (order.do, item) {
    case ("open", _): return try await open()
    case ("click", _): _ = app.tabView.accessibilityPerformPress()
    case ("drag the tab", _): dragTab(through: order.moments ?? [])
    case ("tab picture", _): return pictureOfTab() ?? "none"
    case ("shortcut", _): return "\(HotKey.pretend())"
    case ("show", _):
      if let project = desk.projects.first(where: { $0.name == order.text }) {
        app.visit.show(project.key)
      }
    case ("menu", _):
      // The tab's own menu; with a text, that line of it is pressed.
      let menu = app.tabView.makeMenu()
      if !order.text.isEmpty {
        let menus = [menu] + menu.items.compactMap(\.submenu)
        guard let menu = menus.first(where: { $0.indexOfItem(withTitle: order.text) >= 0 })
        else { return "no such line" }
        menu.performActionForItem(at: menu.indexOfItem(withTitle: order.text))
      }
      return menu.items.filter { !$0.isSeparatorItem }
        .map { ($0.state == .on ? "✓ " : "") + $0.title }.joined(separator: " | ")
    case ("open all", _):
      opensAll = order.text != "off"
      openNew()
    case ("move the Dock", _):
      app.window.findPlace = { [find = app.window.findPlace] in
        var place = find()
        place?.floor += 50
        return place
      }
    case ("resize", _):
      // The next window is as if the screen were so high; without a number, as
      // it is.
      app.window.findPlace = { [findPlace] in
        var place = findPlace()
        if let height = Double(order.text) {
          place?.screen.size = CGSize(width: (height * 1.6).rounded(), height: height)
        }
        return place
      }
    case ("load late", var item?):
      // As when too much was on its way; the hub is asked for the rest at once.
      item.isBrief = true
      item.options = nil
      guard let project = desk.project(of: item.id) else { return "none" }
      item.id = item.id.split(separator: "/").last.map(String.init) ?? item.id
      board.apply(.card(project: project, item))
    case ("watch memory", _):
      _ = memory?.end()
      memory = MemoryWatch()
    case ("most memory", _):
      defer { memory = nil }
      return String(memory?.end() ?? 0)
    case ("all", _): app.window.parts?.showAll(order.text != "off")
    case ("filter", _): 
      desk.filter = Set(order.text.map { $0 == "L" ? Desk.later : $0 == "R" ? Desk.review : $0.wholeNumberValue ?? 0 })
    case ("key", _): return "\(press(order.text))"
    case ("mouse", _): return "\(order.mouse.map(press) ?? false)"
    case ("hover", _):
      let view = app.window.panel?.contentView?.subviews.lazy.compactMap { $0 as? PointerView }.first
      if let mouse = order.mouse, let event = move(to: mouse) {
        view?.mouseMoved(with: event)
      } else {
        view?.onMove?(nil)
      }
    case ("pasteboard", _):
      return app.window.parts?.tips.pasteboard.name.rawValue ?? ""
    case ("copied", _):
      return app.window.parts?.tips.pasteboard.string(forType: .string) ?? "nothing"
    case ("paste", _):
      // As the menu does for Command+V, from the pasteboard of this check.
      guard let field = app.window.panel?.firstResponder as? FieldText,
        app.window.parts?.tips.pasteboard.name != .general
      else { return "no field" }
      let line = NSMenuItem(title: "", action: #selector(NSText.paste(_:)), keyEquivalent: "")
      guard field.validateUserInterfaceItem(line) else { return "refused" }
      field.paste(line)
    case ("remove picture", _):
      let id = order.card.isEmpty ? Desk.messageField : order.card
      desk.removePicture(order.text, from: id)
    case ("wheel", _):
      return "\(wheel(by: Int32(order.text) ?? 0, inCard: !order.card.isEmpty))"
    case ("picture", _):
      guard let picture = order.picture, let parts = app.window.parts else { return "none" }
      return picture.draw(parts, in: app.window.panel) ?? "none"
    case ("state", _): return try state()
    case ("arrange", _):
      guard let arrangement = Arrangement(rawValue: order.text) else { return "none" }
      if let parts = app.window.parts { parts.show(arrangement) } else { board.show(arrangement) }
    case ("flip", _): app.window.parts?.flip(next: order.text != "last")
    case ("bring", let item?): app.window.parts?.bring(item.id)
    case ("swipe", _): return "\(order.swipe.map { $0.send(to: app.window.panel) } ?? false)"
    case ("moments", _):
      guard let parts = app.window.parts, let panel = app.window.panel else { return "none" }
      app.window.stage?.finish()
      return await Moments(parts, in: panel).draw(order.moments ?? []) { [board] in
        if let item { await board.send(item.id) } else { parts.flip(next: order.text != "last") }
      }
    case ("listen", _): Spoken.listen()
    case ("spoken", _): return Spoken.all(in: app.window.panel?.contentView)
    case ("act", _): return "\(Spoken.act(order.text, in: app.window.panel?.contentView))"
    case ("calm", _): app.window.parts?.isCalm = { order.text == "on" }
    case ("count frames", _): frames = FrameCount(in: app.window.panel)
    case ("frames", _):
      defer { frames = nil }
      return frames?.end() ?? "none"
    case ("watch moves", _): moves = MoveWatch(in: app.window.panel)
    case ("moves", _):
      defer { moves = nil }
      return moves?.end() ?? "none"
    case ("focus", _): return "\(focus(hint: order.text))"
    case ("pick", let item?):
      if let verdict = Verdict(rawValue: order.text) {
        board.pick(verdict, on: item)
      } else {
        board.pick(order.text, on: item)
      }
    case ("write to Claude", _): desk.message = order.text
    case ("write", let item?): board.write(order.text, on: item)
    case ("other", let item?): board.writeOther(order.text, on: item)
    case ("send", let item?): await board.send(item.id)
    case ("agree", let item?): await board.agree(item.id)
    case ("keep open", let item?): await board.keepOpen(item.id)
    case ("fold", let item?): board.fold(item.id)
    case ("details", let item?): board.foldDetails(item.id)
    case ("earlier", let item?): board.showEarlier(item)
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
      openNew()
      try await Task.sleep(for: .milliseconds(1))
    }
    CATransaction.flush()
    return String(format: "%.0f", (.now - asked) / .milliseconds(1))
  }

  // MARK: the tab

  /// Presses the tab in its middle, takes the pointer through these points, and lets
  /// go. Each is two numbers: how far from the left and from the top of the screen's
  /// free part, 0 to 1.
  private func dragTab(through points: [Double]) {
    guard let room = NSScreen.screens.first?.visibleFrame else { return }
    let tab = app.tabView
    let start = NSPoint(x: app.tab.frame.midX, y: app.tab.frame.midY)
    let stops = stride(from: 0, to: points.count - 1, by: 2).map {
      NSPoint(
        x: room.minX + room.width * points[$0], y: room.maxY - room.height * points[$0 + 1])
    }
    defer { tab.findPointer = { NSEvent.mouseLocation } }
    func hand(_ type: NSEvent.EventType, _ point: NSPoint, _ to: (NSEvent) -> Void) {
      tab.findPointer = { point }
      let place = NSPoint(x: tab.bounds.midX, y: tab.bounds.midY)
      NSEvent.mouseEvent(
        with: type, location: place, modifierFlags: [], timestamp: 0,
        windowNumber: app.tab.windowNumber, context: nil, eventNumber: 0, clickCount: 1,
        pressure: 1
      ).map(to)
    }
    hand(.leftMouseDown, start, tab.mouseDown)
    for stop in stops { hand(.leftMouseDragged, stop, tab.mouseDragged) }
    hand(.leftMouseUp, stops.last ?? start, tab.mouseUp)
  }

  private func pictureOfTab() -> String? {
    let tab = app.tabView
    guard let picture = tab.bitmapImageRepForCachingDisplay(in: tab.bounds) else { return nil }
    tab.cacheDisplay(in: tab.bounds, to: picture)
    return picture.representation(using: .png, properties: [:])?.base64EncodedString()
  }

  // MARK: keys, given to the app's own window only

  private func press(_ name: String) -> Bool {
    let keys: [String: (code: UInt16, letters: String)] = [
      "return": (36, "\r"), "escape": (53, "\u{1b}"), "up": (126, "\u{f700}"),
      "down": (125, "\u{f701}"), "page up": (116, "\u{f72c}"), "page down": (121, "\u{f72d}"),
      "x": (7, "x"), "1": (18, "1"), "2": (19, "2"), "9": (25, "9"), "left": (123, "\u{f702}"),
      "right": (124, "\u{f703}"), "r": (15, "r"), "/": (44, "/"),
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
    guard let panel = app.window.panel else { return false }
    var place = NSPoint(x: mouse.x, y: panel.frame.height - mouse.y)
    if mouse.inWindow != true {
      guard let cards = panel.list?.documentView else { return false }
      let scale = panel.backingScaleFactor
      place = cards.convert(NSPoint(x: mouse.x / scale, y: mouse.y / scale), to: nil)
    }
    panel.pointer = place
    let isClick = mouse.click > 0
    var types: [NSEvent.EventType] = isClick ? [.leftMouseDown, .leftMouseUp] : [.mouseMoved]
    if mouse.drag != nil { types.insert(contentsOf: [.leftMouseDragged, .leftMouseDragged], at: 1) }
    for type in types {
      if type == .leftMouseDragged { place.x += (mouse.drag ?? 0) / 2 }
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

  /// The pointer comes to this point of the window.
  private func move(to mouse: MouseOrder) -> NSEvent? {
    guard let panel = app.window.panel else { return nil }
    return NSEvent.mouseEvent(
      with: .mouseMoved, location: NSPoint(x: mouse.x, y: panel.frame.height - mouse.y),
      modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
      windowNumber: panel.windowNumber, context: nil, eventNumber: 0, clickCount: 0, pressure: 0)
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
    guard let panel = app.window.panel,
      let field = panel.fields.first(where: { $0.field.hint == hint })
    else { return false }
    return panel.makeFirstResponder(field.field)
  }

  // MARK: what the app knows and costs

  /// As macOS has it: `sharingType` keeps saying `.none` after that was changed back.
  private var isTabCaptured: Bool {
    let about =
      CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(app.tab.windowNumber))
      as? [[String: Any]]
    return about?.first?[kCGWindowSharingState as String] as? Int != 0
  }

  private struct State: Encodable {
    var isOpen: Bool
    var isVisible: Bool
    /// How much of it you see, and whether macOS draws it.
    var opacity: CGFloat
    var isDrawn: Bool
    /// What was chosen, and what the cards are now.
    var shade: String
    var isDark: Bool
    var isTabCaptured: Bool
    var arrangement: String
    /// The cards of the stack that can be seen, as `id role`.
    var stack: [String]
    /// How many cards wait behind the front one.
    var behind: Int
    /// Pictures play instead of the real cards.
    var isMoving: Bool
    /// The layers of pictures that are there.
    var moving: Int
    /// Where the front card lies in the window: left, top, width, height.
    var front: [Double]
    /// The top edges of the cards in the list.
    var tops: [String: Double]
    /// Where the card began that flies to its icon now.
    var flightTop: Double?
    /// How tall its picture is.
    var flightHeight: Double?
    /// The window's number, also while it is kept out of sight.
    var window: Int?
    var project: String?
    /// The project your messages go to.
    var partner: String?
    var headline: [String]
    /// The cards in the list, by the title of their section.
    var sections: [String: [String]]
    /// The one Command+Return would send.
    var marked: String?
    var hasCursor: Bool
    /// Each field in the window, by its hint: where what is selected begins and
    /// ends, how far it is scrolled, its place and size, and how much of the
    /// cursor's line is out of sight.
    var fields: [String: [Double]]
    /// Cards whose details are open.
    var details: [String]
    var cardsHeard: Int
    /// How far down the list is, in points.
    var scrolled: Double
    /// The address in the box beside the pointer.
    var namedLink: String?
    /// Where a picture lies on its card, and where once it is enlarged.
    var picture: [Double]?
    var enlarged: [Double]?
    /// Where each picture lies, by its id; and how many pasted ones are on their way.
    var picturePlaces: [String: [Double]]
    var adding: Int
    var messagePictures: [String]
    /// The card that is big, and where it lies.
    var big: String?
    var bigCard: [Double]?
    /// How far down its text is scrolled, and where that lies.
    var bigScrolled: Double?
    var bigText: [Double]?
    /// Where big cards are answered.
    var answerPlace: String
    /// How many pixels wide the enlarged one is.
    var enlargedPixels: Int?
    /// The message bar and your messages, if they are open.
    var isWriting: Bool
    var showsMessages: Bool
    var message: String
    var messageError: String?
    /// What was said there, yours as "You: …".
    var said: [String]
    /// What the button on the line says about the session.
    var listens: String
    var hasNewReply: Bool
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
    var projects: [String]
    /// The words of the info box that is shown.
    var tip: String?
    var isCopied: Bool
    var isChoosing: Bool
    var waves: Int
    /// The cards of the list that are open, and where each lies.
    var open: [String]
    var cards: [String: [Double]]
    /// The numbers on the hourglass and on the tick.
    var counts: [Int]
    /// Cards that landed on the hourglass and on the tick, and those in the air.
    var landed: [Int]
    var flying: Int
    /// How far the list's cards reach into the dark above the line, and whether
    /// they run under the bar.
    var reach: Double
    var under: Double
    /// Where things lie in the window: left, top, width, height.
    var spots: [String: [Double]]
    /// From the bottom of the keys to the Dock; to the edge without one.
    var aboveDock: Double
    /// The tab's edge, and how far it is from the left, the right, the top and the
    /// bottom of the screen's free part.
    var tabEdge: String
    var tab: [Double]
    /// It can be seen and pressed.
    var showsTab: Bool
    /// Memory in MB, as Activity Monitor counts it, and processor time in seconds.
    var memory: Double
    var processor: Double
  }

  private func state() throws -> String {
    let headline = Headline(
      desk, hub: app.window.hub, isLoaded: app.visit.isLoaded,
      in: board.arrangement, isEmpty: board.isEmpty)
    let cards = desk.needs + desk.working + desk.resolved
    let parts = app.window.parts
    func corners(_ place: CGRect) -> [Double] {
      [place.minX, place.minY, place.width, place.height].map(Double.init)
    }
    var spots = Dictionary(
      (parts?.infoPlaces ?? [:]).map { ($0.key.words, corners($0.value)) }) { one, _ in one }
    spots["box"] = parts?.places[.box].map(corners)
    spots["keys"] = parts?.places[.keys].map(corners)
    spots["Scroll to end"] = parts?.places.first {
      if case .toEnd = $0.key { true } else { false }
    }.map { corners($0.value) }
    let screen = app.window.panel?.screen
    let dock = screen.map { $0.visibleFrame.minY - $0.frame.minY } ?? 0
    let below = (app.window.panel?.frame.height ?? 0) - (parts?.places[.keys]?.maxY ?? 0)
    let room = NSScreen.screens.first?.visibleFrame ?? .zero
    let tab = [
      app.tab.frame.minX - room.minX, room.maxX - app.tab.frame.maxX,
      room.maxY - app.tab.frame.maxY, app.tab.frame.minY - room.minY,
    ].map { Double($0) }
    let state = State(
      isOpen: app.visit.isOpen, isVisible: app.window.panel?.isVisible == true,
      opacity: app.window.panel?.alphaValue ?? 0,
      isDrawn: app.window.panel?.occlusionState.contains(.visible) == true,
      shade: app.tabView.shade.rawValue, isDark: app.window.parts?.isDark ?? Type.isDark,
      isTabCaptured: isTabCaptured,
      arrangement: board.arrangement.rawValue,
      stack: board.slots.map { "\($0.item.id) \($0.role)" }, behind: board.behind,
      isMoving: app.window.parts?.isTurning == true,
      moving: app.window.panel?.motion?.canvas.sublayers?.count ?? 0,
      front: app.window.parts?.places[.front].map {
        [$0.minX, $0.minY, $0.width, $0.height].map(Double.init)
      } ?? [],
      tops: Dictionary(
        uniqueKeysWithValues: cards.compactMap { card in
          app.window.parts?.places[.card(card.id)].map { (card.id, Double($0.minY)) }
        }),
      flightTop: app.window.panel?.motion?.flightTop,
      flightHeight: app.window.panel?.motion?.flightHeight,
      window: app.window.panel?.windowNumber,
      project: desk.isAll ? "All projects" : desk.projects.first { $0.key == desk.current }?.name,
      partner: desk.projects.first { $0.key == desk.partner }?.name,
      headline: [headline.title, headline.note, headline.instead].compactMap { $0 },
      sections: Dictionary(
        uniqueKeysWithValues: board.sections.map { ($0.title, $0.items.map(\.id)) }),
      marked: board.marked, hasCursor: app.window.panel?.firstResponder is FieldText,
      fields: Dictionary(
        (app.window.panel?.fields ?? []).map { field in
          let selected = field.field.selectedRange()
          var place = field.convert(field.bounds, to: nil)
          place.origin.y = (app.window.panel?.frame.height ?? 0) - place.maxY
          return (
            field.field.hint,
            [Double(selected.location), Double(selected.location + selected.length)]
              + [Double(field.contentView.bounds.minY)] + corners(place) + [Double(field.cursorOutOfSight)]
          )
        }, uniquingKeysWith: { first, _ in first }),
      details: cards.map(\.id).filter(board.hasDetailsOpen), cardsHeard: cardsHeard,
      scrolled: Double(app.window.panel?.list?.contentView.bounds.minY ?? 0),
      namedLink: app.window.parts?.namedLink?.url.absoluteString,
      picture: parts?.places.first {
        if case .picture = $0.key { true } else { false }
      }.map { corners($0.value) },
      enlarged: parts?.enlarged == nil ? nil : parts?.places[.enlarged].map(corners),
      picturePlaces: Dictionary(
        (parts?.places ?? [:]).compactMap {
          if case .picture(let key) = $0.key { (key.attachment, corners($0.value)) } else { nil }
        }) { one, _ in one },
      adding: (cards.map(\.id) + [Desk.messageField]).reduce(0) { $0 + desk.adding(to: $1) },
      messagePictures: desk.messagePictures.map(\.id),
      big: board.big?.id, bigCard: board.big == nil ? nil : parts?.places[.big].map(corners),
      bigScrolled: board.big == nil
        ? nil
        : parts?.places[.bigText].flatMap { app.window.panel?.scroller(at: $0) }
          .map { Double($0.contentView.bounds.minY) },
      bigText: board.big == nil ? nil : parts?.places[.bigText].map(corners),
      answerPlace: board.answerPlace.rawValue,
      enlargedPixels: parts?.enlarged?.image.width,
      isWriting: parts?.isWriting == true, showsMessages: parts?.showsMessages == true,
      message: desk.message, messageError: desk.messageError,
      said: desk.messages.map {
        ($0.message.author == .human ? "You: " : "Claude: ") + ($0.message.text ?? "")
      },
      listens: desk.reach.words, hasNewReply: desk.hasNewReply,
      pictures: app.pictures.held,
      needs: desk.needs.map(\.id), working: desk.working.map(\.id),
      resolved: desk.resolved.map(\.id), onScreen: desk.onScreen.sorted(),
      whole: cards.filter { !$0.isBrief }.map(\.id),
      drafts: Dictionary(uniqueKeysWithValues: cards.map { ($0.id, desk[draft: $0.id]) })
        .filter { !$0.value.isEmpty },
      errors: desk.errors, webTrouble: board.webTrouble,
      projects: desk.projects.map(\.name),
      tip: parts?.tips.shown?.words, isCopied: parts?.tips.isCopied == true,
      isChoosing: parts?.isChoosing == true, waves: parts?.waves ?? 0,
      open: board.sections.flatMap(\.items).filter(board.isUnfolded).map(\.id),
      cards: Dictionary(
        uniqueKeysWithValues: cards.compactMap { card in
          parts?.places[.card(card.id)].map { (card.id, corners($0)) }
        }),
      counts: parts.map { [$0.count(in: .working), $0.count(in: .resolved)] } ?? [],
      landed: [parts?.turns ?? 0, parts?.ticks ?? 0],
      flying: parts?.flights.count ?? 0, reach: Double(parts?.reach ?? 0),
      under: Double(parts?.under ?? 0), spots: spots,
      aboveDock: Double(dock > 10 ? below - dock : below),
      tabEdge: app.tabView.edge.rawValue, tab: tab,
      showsTab: app.tab.alphaValue > 0 && !app.tab.ignoresMouseEvents, memory: Self.memory,
      processor: Self.processor)
    return String(decoding: try JSONEncoder().encode(state), as: UTF8.self)
  }

  nonisolated static var memory: Double {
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

  static var processor: Double {
    var used = rusage()
    getrusage(RUSAGE_SELF, &used)
    let seconds = used.ru_utime.tv_sec + used.ru_stime.tv_sec
    return Double(seconds) + Double(used.ru_utime.tv_usec + used.ru_stime.tv_usec) / 1e6
  }

  /// What the processor has done so far, in millions of instructions. Unlike
  /// the time, that is the same when the Mac runs slower to save power.
  static var work: Double {
    var used = rusage_info_v4()
    let result = withUnsafeMutablePointer(to: &used) {
      $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
        proc_pid_rusage(getpid(), RUSAGE_INFO_V4, $0)
      }
    }
    return result == 0 ? Double(used.ri_instructions) / 1e6 : -1
  }
}
