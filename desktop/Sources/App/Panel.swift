import AppKit

extension NSEvent {
  /// How often the pointer was clicked for what happens now: 2 for the second
  /// click of a double-click, nil when it was not the pointer.
  static var clicks: Int? {
    guard let event = NSApp.currentEvent, [.leftMouseDown, .leftMouseUp].contains(event.type),
      // Else it is an old one, and this press came from VoiceOver.
      ProcessInfo.processInfo.systemUptime - event.timestamp < 1
    else { return nil }
    return event.clickCount
  }
}

/// A window that never activates the app, so the app you work in stays in front.
final class Panel: NSPanel {
  /// Whether you can type in it. The app you work in is still the active one.
  var takesKeys = false
  /// Looks at each key press first; true when it was meant for the window itself.
  var onKey: ((NSEvent) -> Bool)?
  /// The same for the mouse wheel, for swipes, and for fingers that move apart.
  var onSwipe: ((NSEvent) -> Bool)?
  /// Told of each click before anything else is; `clicks` is 2 for the second one
  /// of a double-click.
  var onClick: ((_ clicks: Int) -> Void)?
  /// A double-click changed what lies under the pointer: a third click would be
  /// for something you haven't seen.
  var ignoresMoreClicks = false
  /// Where the app's own check says the pointer is, instead of the person's.
  var pointer: NSPoint?

  override var mouseLocationOutsideOfEventStream: NSPoint {
    pointer ?? super.mouseLocationOutsideOfEventStream
  }
  override var canBecomeKey: Bool { takesKeys }
  override var canBecomeMain: Bool { false }

  init(level: NSWindow.Level) {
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

  /// The list of cards, or the front card's text: the outermost scroll view.
  var list: NSScrollView? { contentView.flatMap(Self.scroller) }

  /// The scroll view that lies here, counted from the window's upper left corner.
  func scroller(at place: CGRect) -> NSScrollView? {
    let height = frame.height
    func find(in view: NSView) -> NSScrollView? {
      if let found = view as? NSScrollView {
        let frame = found.convert(found.bounds, to: nil)
        let isHere =
          abs(frame.minX - place.minX) < 2 && abs(height - frame.maxY - place.minY) < 2
          && abs(frame.width - place.width) < 2
        return isHere ? found : nil
      }
      return view.subviews.lazy.compactMap(find).first
    }
    return contentView.flatMap(find)
  }

  /// Those you can write in.
  var fields: [FieldScroller] {
    func find(in view: NSView) -> [FieldScroller] {
      (view as? FieldScroller).map { [$0] } ?? view.subviews.flatMap(find)
    }
    return contentView.map(find) ?? []
  }

  func moveList(by distance: CGFloat) {
    guard let list, let cards = list.documentView else { return }
    let seen = list.contentView.bounds
    let end = max(0, cards.frame.height - seen.height)
    let place = min(end, max(0, seen.minY + distance))
    list.contentView.scroll(to: NSPoint(x: seen.minX, y: place))
    list.reflectScrolledClipView(list.contentView)
  }

  /// The first scroll view in a view, or the view itself; not one you write in.
  static func scroller(in view: NSView) -> NSScrollView? {
    if view is FieldScroller { return nil }
    return (view as? NSScrollView) ?? view.subviews.lazy.compactMap(scroller).first
  }

  override func sendEvent(_ event: NSEvent) {
    switch event.type {
    case .leftMouseDown where event.clickCount < 2: ignoresMoreClicks = false
    case .leftMouseDown, .leftMouseDragged, .leftMouseUp:
      if ignoresMoreClicks { return }
    default: break
    }
    switch event.type {
    case .keyDown where onKey?(event) == true: return
    case .scrollWheel where onSwipe?(event) == true: return
    case .magnify where onSwipe?(event) == true: return
    case .leftMouseDown: onClick?(event.clickCount)
    default: break
    }
    super.sendEvent(event)
  }
}
