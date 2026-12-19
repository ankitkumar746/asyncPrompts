/// What the tab says: how the connection to the hub is, and how many cards wait.
struct TabStatus: Equatable {
  enum Link { case asleep, connecting, live, appTooOld, hubTooOld }

  var link = Link.asleep
  var waiting = 0

  /// The number on the tab. None while it can't be trusted, and none at zero.
  var number: Int? { link == .live && waiting > 0 ? waiting : nil }

  /// The menu's first line, when there is something to know or do.
  var note: String? {
    switch link {
    case .asleep: "Starts with your next Claude Code session"
    case .appTooOld: "Update: run npm run desktop"
    case .hubTooOld: "Restart your Claude Code sessions to finish the update"
    case .connecting, .live: nil
    }
  }

  /// What VoiceOver says.
  var spoken: String { note ?? (link == .live ? "\(waiting) waiting for you" : "connecting") }
}
