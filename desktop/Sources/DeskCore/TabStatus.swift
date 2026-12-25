/// What the tab shows.
public struct TabStatus: Equatable, Sendable {
  /// What is known of the hub. There is no "connecting": until the hub has
  /// answered, the tab goes on showing what was true before.
  public enum Hub: Sendable { case asleep, live, appTooOld, hubTooOld }

  public var hub = Hub.asleep
  /// Cards that wait for the human, over all projects.
  public var waiting = 0

  public init(hub: Hub = .asleep, waiting: Int = 0) {
    self.hub = hub
    self.waiting = waiting
  }

  /// The number on the tab; the tab is faded without one.
  public var number: Int? { hub == .live && waiting > 0 ? waiting : nil }

  /// The menu's first line, when there is something to know or do.
  public var note: String? {
    switch hub {
    case .asleep: "Starts with your next Claude Code session"
    case .appTooOld: "Update: run npm run desktop"
    case .hubTooOld: "Restart your Claude Code sessions to finish the update"
    case .live: nil
    }
  }

  /// What VoiceOver says.
  public var spoken: String { note ?? "\(waiting) waiting for you" }
}
