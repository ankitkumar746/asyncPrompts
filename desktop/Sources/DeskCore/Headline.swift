/// The large line at the top of the window, and the words in place of the
/// cards when there are none to show.
public struct Headline: Equatable, Sendable {
  public var title: String
  /// Under the title, while the cards shown can't be answered.
  public var note: String?
  public var instead: String?

  init(title: String, note: String? = nil, instead: String? = nil) {
    self.title = title
    self.note = note
    self.instead = instead
  }

  /// `isStackEmpty`: nil when the list is shown.
  @MainActor public init(
    _ desk: Desk, hub: TabStatus.Hub, isLoaded: Bool, isStackEmpty: Bool? = nil
  ) {
    let cards = desk.needs + desk.working + desk.resolved
    var note = TabStatus(hub: hub).note
    if cards.isEmpty, let note {
      let title = hub == .asleep ? "asyncPrompts is not running" : "asyncPrompts needs an update"
      self.init(title: title, instead: note)
      return
    }
    if hub == .asleep { note = "asyncPrompts is not running. What you write is kept." }
    let project = desk.projects.first { $0.key == desk.current }
    // The hub's own count, so it is right before the cards are there, and the
    // same as on the tab.
    self.init(title: Self.count(project?.needs ?? 0), note: note)
    if desk.projects.isEmpty {
      instead = "Claude's cards will show up here."
    } else if cards.isEmpty {
      instead =
        project?.unreadable == true
        ? "The saved cards of this project can't be read."
        : isLoaded ? "No cards here yet." : "Loading the cards…"
    } else if let isStackEmpty {
      guard isStackEmpty else { return }
      instead =
        !isLoaded
        ? "Loading the cards…"
        : desk.needs.isEmpty ? "You are all caught up." : "No cards with this priority."
    } else if !cards.contains(where: desk.shows) {
      instead = "No cards with this priority."
    }
  }

  private static func count(_ needs: Int) -> String {
    let words = [
      "Nothing needs", "One thing needs", "Two things need", "Three things need",
      "Four things need", "Five things need", "Six things need", "Seven things need",
    ]
    return (words.indices.contains(needs) ? words[needs] : "\(needs) things need") + " you"
  }
}
