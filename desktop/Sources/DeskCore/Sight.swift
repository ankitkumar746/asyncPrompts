/// Tells `Desk` which cards one window shows. Each window gets its own: views
/// say that they have gone some time later, perhaps when the next window or
/// project already shows a card with the same id.
@MainActor public final class Sight {
  private struct Card: Hashable {
    var project: String
    var id: String
  }
  private let desk: Desk
  /// How many views of each: when a card changes its place, the new view comes
  /// before the old one goes.
  private var views: [Card: Int] = [:]
  private var hasEnded = false
  /// The window is kept, but can't be seen.
  public var isHidden = false { didSet { tell() } }

  public init(_ desk: Desk) { self.desk = desk }

  public func appeared(_ id: String, in project: String) {
    views[Card(project: project, id: id), default: 0] += 1
    tell()
  }

  public func disappeared(_ id: String, in project: String) {
    let card = Card(project: project, id: id)
    views[card] = views[card].flatMap { $0 > 1 ? $0 - 1 : nil }
    tell()
  }

  /// Asks once more for a card that could not be loaded.
  public func retry(_ id: String, in project: String) {
    guard !hasEnded, !isHidden, project == desk.current else { return }
    desk.onScreen.remove(id)
    tell()
  }

  /// The window has closed.
  public func end() {
    views = [:]
    tell()
    hasEnded = true
  }

  private func tell() {
    guard !hasEnded else { return }
    let seen = Set(isHidden ? [] : views.keys.filter { $0.project == desk.current }.map(\.id))
    if desk.onScreen != seen { desk.onScreen = seen }
  }
}
