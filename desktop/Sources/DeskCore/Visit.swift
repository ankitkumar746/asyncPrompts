import Foundation
import Observation

/// The window's coming and going: which project it shows, and when the cards
/// leave memory again.
@MainActor @Observable public final class Visit {
  public private(set) var isOpen = false
  /// Every card of the project has come.
  public private(set) var isLoaded = false
  /// The project shown last, also before the app was started.
  public private(set) var last: String?
  /// "All" is on: the cards of every project. Off when the app starts, because no
  /// priority is chosen then, and nothing would show.
  public private(set) var showsAll = false

  @ObservationIgnored private let board: Board
  private var desk: Desk { board.desk }
  /// `HubLink.open`: asks for a project's cards, or for none.
  @ObservationIgnored private let follow: (String?) -> Void
  /// Projects the hub did not know, until it sends another list.
  @ObservationIgnored private var missing: Set<String> = []

  /// How long the cards are kept after the window has closed.
  @ObservationIgnored var keep = Duration.seconds(3)
  @ObservationIgnored private var leaving: Task<Void, Never>?
  /// The cards have left memory.
  @ObservationIgnored public var onLeave: (() -> Void)?

  public init(_ board: Board, last: String?, follow: @escaping (String?) -> Void) {
    self.board = board
    self.last = last
    self.follow = follow
  }

  public func open() {
    leaving?.cancel()
    isOpen = true
    if desk.current == nil { choose() }
  }

  public func close() {
    guard isOpen else { return }
    isOpen = false
    board.leaveAll()
    desk.drafts.save()
    leaving = Task { [weak self, keep] in
      try? await Task.sleep(for: keep)
      if !Task.isCancelled { self?.leave() }
    }
  }

  private func leave() {
    switchTo(nil)
    board.goBack()
    onLeave?()
  }

  /// Every project at once, or the one shown last again.
  public func showAll(_ isOn: Bool) {
    guard isOn != showsAll else { return }
    showsAll = isOn
    if isOpen { choose() }
  }

  public func show(_ project: String) {
    showsAll = false
    if project != desk.current { switchTo(project) }
  }

  /// Asks for the project's cards again. Those shown stay until the new ones come.
  public func reload() { if let project = desk.current { follow(project) } }

  private func switchTo(_ project: String?) {
    isLoaded = false
    board.forget()
    if let project, project != Desk.all { last = project }
    desk.home = last
    desk.current = project
    board.recall()
    follow(project)
  }

  /// The one shown last, else the first with a waiting card, else the first.
  private func choose() {
    if showsAll { return switchTo(Desk.all) }
    let known = desk.projects.filter { !missing.contains($0.key) }
    let readable = known.filter { !$0.unreadable }
    let projects = readable.isEmpty ? known : readable
    let chosen =
      projects.first { $0.key == last } ?? projects.first { $0.needs > 0 } ?? projects.first
    if let chosen { switchTo(chosen.key) }
  }

  public func apply(_ event: HubEvent) {
    board.apply(event)
    switch event {
    case .projects: missing = []
    case .missing(let project): missing.insert(project)
    case .ready(let project) where project == desk.current: isLoaded = true
    case .session, .cards, .card, .cardUnreadable, .ready: break
    }
    if isOpen, desk.current == nil { choose() }
  }
}
