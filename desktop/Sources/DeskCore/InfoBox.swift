import CoreGraphics

/// What a small box beside the pointer explains.
public enum InfoSpot: Hashable, Sendable {
  /// Its box also holds a button.
  case project
  /// 0 stands for cards without one, and `Desk.later` for those put aside.
  case priority(Int)
  case working, resolved, quit
  /// The button for light or dark cards.
  case shade
  /// The cards of every project.
  case all
  /// The button for a message to Claude. What the session does is said with it.
  case message

  public static let every: [InfoSpot] =
    [.project, .all, .working, .resolved, .shade, .quit, .message] + [Desk.later, 1, 2, 3].map(InfoSpot.priority)

  public var words: String {
    switch self {
    case .project: "Project"
    case .all: "Cards from All Projects"
    case .priority(1): "Highest Priority"
    case .priority(2): "Medium Priority"
    case .priority(Desk.later): "Put Aside for Later"
    case .priority: "Low Priority"
    case .working: "Claude is working"
    case .resolved: "Resolved"
    case .message: "Message Claude (/)"
    case .shade: "Light or Dark"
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
    if let spot = InfoSpot.every.first(where: { places[$0]?.contains(pointer) == true }) {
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
