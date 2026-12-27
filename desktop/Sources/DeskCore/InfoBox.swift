import CoreGraphics

/// What a small box beside the pointer explains.
public enum InfoSpot: Hashable, Sendable {
  /// Its box also holds a button.
  case project
  /// 0 stands for cards without one, `Desk.later` for those put aside, and
  /// `Desk.review` for those Claude wants to close.
  case priority(Int)
  case working, resolved, quit
  /// The button for light or dark cards.
  case shade
  /// The cards of every project.
  case all
  /// The button for a message to Claude. What the session does is said with it.
  case message
  /// The time on a card that Claude has changed: says when it was made.
  case created(card: String, words: String, isBig: Bool)

  /// Those that are always there; the bar's lie over the cards.
  public static let every: [InfoSpot] =
    [.project, .all, .working, .resolved, .shade, .quit, .message] + [Desk.review, Desk.later, 1, 2, 3].map(InfoSpot.priority)

  public var words: String {
    switch self {
    case .project: "Project"
    case .all: "Cards from All Projects"
    case .priority(1): "Highest Priority"
    case .priority(2): "Medium Priority"
    case .priority(Desk.later): "Put Aside for Later"
    case .priority(Desk.review): "Claude Wants to Close"
    case .priority: "Low Priority"
    case .working: "Claude is working"
    case .resolved: "Resolved"
    case .message: "Message Claude (/)"
    case .shade: "Light or Dark"
    case .created(_, let words, _): words
    case .quit: "Quit asyncPrompts on the desktop (⌘Q)"
    }
  }
}

/// Which box to show for where the pointer is, and how soon.
public enum InfoBox {
  /// `box`: where the project's box lies while it is shown. It stays while the
  /// pointer is on it or on its way there, because it holds a button.
  public static func spot(
    at pointer: CGPoint?, in places: [InfoSpot: CGRect], shown: InfoSpot?, box: CGRect?
  ) -> InfoSpot? {
    guard let pointer else { return nil }
    let under = places.filter { $0.value.contains(pointer) }
    if let spot = InfoSpot.every.first(where: { under[$0] != nil }) ?? under.keys.first {
      return spot
    }
    guard shown == .project, let box, let button = places[.project] else { return nil }
    let isNear =
      box.insetBy(dx: -6, dy: -18).contains(pointer)
      || button.insetBy(dx: -4, dy: -4).contains(pointer)
    return isNear ? .project : nil
  }

  /// A moment, so that nothing flickers when the pointer only passes by. From
  /// one box to the next it goes faster.
  public static func delay(from shown: InfoSpot?, to next: InfoSpot?) -> Duration {
    next == nil ? .milliseconds(150) : shown == nil ? .milliseconds(300) : .milliseconds(50)
  }
}
