/// Tells `Desk` which cards one window shows. Each window gets its own: views
/// say that they have gone some time later, perhaps when the next window or
/// project already shows a card with the same id.
@MainActor public final class Sight {
  private struct Card: Hashable {
    var project: String
    var id: String
  }
  private let desk: Desk
  private var cards: Set<Card> = []
  private var hasEnded = false

  public init(_ desk: Desk) { self.desk = desk }

  public func appeared(_ id: String, in project: String) {
    cards.insert(Card(project: project, id: id))
    tell()
  }

  public func disappeared(_ id: String, in project: String) {
    cards.remove(Card(project: project, id: id))
    tell()
  }

  /// Asks once more for a card that could not be loaded.
  public func retry(_ id: String, in project: String) {
    disappeared(id, in: project)
    appeared(id, in: project)
  }

  /// The window has closed.
  public func end() {
    cards = []
    tell()
    hasEnded = true
  }

  private func tell() {
    guard !hasEnded else { return }
    let seen = Set(cards.filter { $0.project == desk.current }.map(\.id))
    if desk.onScreen != seen { desk.onScreen = seen }
  }
}
