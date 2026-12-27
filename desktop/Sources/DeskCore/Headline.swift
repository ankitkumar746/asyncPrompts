/// The large line at the top of the window, and the words in place of the
/// cards when there are none to show.
public struct Headline: Equatable, Sendable {
  public var title: String
  /// Under the title, while the cards shown can't be answered.
  public var note: String?
  public var instead: String?
  /// `note` or `instead` tells of cards that only the web page can show.
  public private(set) var pointsToPage = false

  init(title: String, note: String? = nil, instead: String? = nil) {
    self.title = title
    self.note = note
    self.instead = instead
  }

  /// `isEmpty`: see `Board`; not needed for all cards.
  @MainActor public init(
    _ desk: Desk, hub: TabStatus.Hub, isLoaded: Bool, in arrangement: Arrangement = .all,
    isEmpty: Bool = false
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
    let title =
      switch arrangement {
      case .working: "Claude is working"
      case .resolved: "Resolved"
      // The hub's own count, so it is right before the cards are there, and the
      // same as on the tab.
      case .stack, .all:
        Self.count(desk.isAll ? desk.projects.reduce(0) { $0 + $1.needs } : project?.needs ?? 0)
      }
    // Else a card that waits for you would be missing without a word.
    let missing = desk.notShown.count
    let unshown =
      missing == 0
      ? nil
      : missing == 1
        ? "1 card can't be shown here. It is on the web page."
        : "\(missing) cards can't be shown here. They are on the web page."
    let waits = desk.needs.contains { !$0.isPutAside }
    let caughtUp =
      "You are all caught up."
      + (desk.putAside.isEmpty ? "" : " What you put aside is under Later.")
    // Why the filter lets nothing through.
    let hidden =
      desk.filter == [Desk.later]
      ? "Nothing is put aside for later."
      : desk.filter == [Desk.review]
      ? "No card waits for you to agree and close it."
      : desk.filter.isEmpty ? caughtUp : "No cards with this priority."
    self.init(title: title, note: note)
    if desk.projects.isEmpty {
      instead = "Claude's cards will show up here."
    } else if desk.hasNoAll {
      instead = TabStatus(hub: .hubTooOld).note
    } else if desk.isAll, desk.filter.isEmpty {
      instead = "Pick P1, P2 or P3 to see those cards from every project."
    } else if cards.isEmpty {
      instead =
        project?.unreadable == true
        ? "The saved cards of this project can't be read."
        : isLoaded ? unshown ?? "No cards here yet." : "Loading the cards…"
    } else if arrangement == .all {
      if !cards.contains(where: desk.shows) { instead = hidden }
    } else if isEmpty {
      let (list, empty) =
        switch arrangement {
        case .working: (desk.working, "Nothing here right now.")
        case .resolved: (desk.resolved, "Nothing here right now.")
        case .stack, .all: (desk.filter.isEmpty && !waits ? [] : desk.needs, desk.isAll || (project?.needs ?? 0) > 0 ? unshown ?? caughtUp : caughtUp)
        }
      instead =
        !isLoaded
        ? "Loading the cards…" : list.isEmpty ? empty : hidden
    }
    if self.note == nil, instead != unshown { self.note = unshown }
    pointsToPage = unshown != nil && (self.note == unshown || instead == unshown)
  }

  private static func count(_ needs: Int) -> String {
    let words = [
      "Nothing needs", "One thing needs", "Two things need", "Three things need",
      "Four things need", "Five things need", "Six things need", "Seven things need",
    ]
    return (words.indices.contains(needs) ? words[needs] : "\(needs) things need") + " you"
  }
}
