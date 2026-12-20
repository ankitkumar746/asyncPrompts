import Foundation
import Observation

/// What the human does with the cards in the window. Its buttons and keys, and
/// the app's own check, all go through here.
@MainActor @Observable public final class Board {
  @ObservationIgnored public let desk: Desk
  @ObservationIgnored private let hub: any HubSending
  /// Hands an address to the browser; false when that did not work.
  @ObservationIgnored private let browse: (URL) -> Bool

  public init(
    _ desk: Desk, hub: any HubSending, arrangement: Arrangement = .stack,
    browse: @escaping (URL) -> Bool
  ) {
    self.desk = desk
    self.hub = hub
    self.arrangement = arrangement
    self.browse = browse
  }

  // MARK: the stack (see BoardStack.swift)

  public internal(set) var arrangement: Arrangement
  /// Told when you choose another arrangement.
  @ObservationIgnored public var onArrange: ((Arrangement) -> Void)?
  /// Each project's order, also while another one is shown.
  var stacks: [String: Stack] = [:]
  /// Every card of this project has come once, so one that is missing is gone.
  var isComplete = false
  /// Cards whose answer is on its way. They keep their places until it is there.
  var leaving: Set<String> = []
  @ObservationIgnored var keys = KeyRule()
  @ObservationIgnored public weak var stage: (any Stage)?

  // MARK: folding

  /// Of the cards that don't wait for the human; those are always open.
  private var unfolded: Set<String> = []
  private var details: Set<String> = []
  private var earlier: [String: Int] = [:]

  public func isUnfolded(_ item: Item) -> Bool {
    item.status == .needsHuman || unfolded.contains(item.id) || held?.id == item.id
  }
  public func fold(_ id: String) {
    if held?.id == id {
      held = nil
      unfolded.remove(id)
    } else {
      unfolded.formSymmetricDifference([id])
    }
  }

  public func hasDetailsOpen(_ id: String) -> Bool { details.contains(id) }
  public func foldDetails(_ id: String) { details.formSymmetricDifference([id]) }

  /// How many earlier messages are shown (see `Talk`).
  public func earlier(_ id: String) -> Int { earlier[id] ?? 0 }
  public func showEarlier(_ id: String) { earlier[id, default: 0] += Talk.step }

  /// Another project is shown, or none.
  public func forget() {
    unfolded = []
    details = []
    earlier = [:]
    held = nil
    inUse = nil
    chosen = []
    webTrouble = [:]
    isComplete = false
    leaving = []
    keys = KeyRule()
    stage?.cleared()
  }

  /// Passes the event on to the desk.
  public func apply(_ event: HubEvent) {
    restack(.event) {
      take(event)
      if case .ready(desk.current) = event { isComplete = true }
    }
  }

  private func take(_ event: HubEvent) {
    // A card that moves to "Claude is working" folds. Not one with words that
    // aren't sent: they would vanish while the human writes.
    if case .card(desk.current, let item) = event, item.status == .needsAgent,
      !desk[draft: item.id].isEmpty, !desk.working.contains(where: { $0.id == item.id })
    {
      desk.apply(event)
      if !desk[draft: item.id].isEmpty { unfolded.insert(item.id) }
    } else {
      desk.apply(event)
    }
    // Nothing is left to write on.
    if let held, desk.resolved.contains(where: { $0.id == held.id }) { self.held = nil }
  }

  // MARK: the list

  public struct Section: Equatable {
    public var title: String
    public var items: [Item]
  }

  /// The card with the cursor in it, and where it was when you came to it. In
  /// another place it would get a new view, and the cursor would be lost.
  struct Held {
    var id: String
    var section: String
    /// The cards above it in its section.
    var above: [String]
  }
  private(set) var held: Held?

  /// The cards the filter lets through; sections without any are left out.
  public var sections: [Section] {
    var sections = [
      Section(title: "Needs you", items: desk.needs.filter(desk.shows)),
      Section(title: "Claude is working", items: desk.working.filter(desk.shows)),
      Section(title: "Resolved", items: desk.resolved.filter(desk.shows)),
    ]
    if let held, let item = sections.flatMap(\.items).first(where: { $0.id == held.id }) {
      for index in sections.indices {
        sections[index].items.removeAll { $0.id == held.id }
        guard sections[index].title == held.section else { continue }
        let last = sections[index].items.lastIndex { held.above.contains($0.id) }
        sections[index].items.insert(item, at: last.map { $0 + 1 } ?? 0)
      }
    }
    return sections.filter { !$0.items.isEmpty }
  }

  /// The cursor is in one of the card's fields now.
  public func enter(_ id: String) {
    guard held?.id != id else { return }
    if let held { leave(held.id) }
    guard let section = sections.first(where: { $0.items.contains { $0.id == id } }) else { return }
    let above = section.items.prefix { $0.id != id }.map(\.id)
    held = Held(id: id, section: section.title, above: above)
  }

  /// The cursor has left the card: it goes where it belongs.
  public func leave(_ id: String) {
    guard held?.id == id else { return }
    restack(.left) { letGo() }
  }

  func letGo() {
    guard let id = held?.id else { return }
    held = nil
    // Words that aren't sent would vanish in a folded card.
    if !desk[draft: id].isEmpty { unfolded.insert(id) }
  }

  /// The window closes.
  func leaveAll() { if let held { leave(held.id) } }

  // MARK: answering

  /// The card the human wrote or picked on last, or clicked into; Command+Return
  /// sends it. The cursor alone is not enough: macOS may have put it there.
  public private(set) var inUse: String?
  /// Every card that was in use and is not sent yet.
  private(set) var chosen: Set<String> = []
  public func use(_ id: String) {
    chosen.insert(id)
    if inUse != id { inUse = id }
  }

  /// A press on an option, or on `Answer.other`.
  public func pick(_ option: String, on item: Item) {
    use(item.id)
    desk[draft: item.id] = Answer.toggle(option, in: desk[draft: item.id], for: item)
  }
  public func pick(_ verdict: Verdict, on item: Item) {
    use(item.id)
    desk[draft: item.id] = Answer.toggle(verdict, in: desk[draft: item.id], for: item)
  }

  // A field also says what it holds without anyone typing, so only a change counts.
  public func write(_ text: String, on item: Item) {
    guard text != desk[draft: item.id].text else { return }
    use(item.id)
    enter(item.id)
    desk[draft: item.id].text = text
  }
  /// Writing in "Other" picks it, as on the web page. Not when Claude changed
  /// the options since you picked: that would pass for having seen the new ones.
  public func writeOther(_ text: String, on item: Item) {
    guard text != desk[draft: item.id].other else { return }
    use(item.id)
    enter(item.id)
    desk[draft: item.id].other = text
    let (draft, optionsChanged) = Answer.current(desk[draft: item.id], for: item)
    if !optionsChanged, !draft.picks.contains(Answer.other), !text.allSatisfy(\.isWhitespace) {
      pick(Answer.other, on: item)
    }
  }

  public func canSend(_ item: Item) -> Bool {
    let draft = desk[draft: item.id]
    // "OK" to a result needs no words, but once is enough.
    guard item.status == .needsHuman || !draft.isEmpty, !desk.isSending(item.id) else {
      return false
    }
    return Answer.input(draft, for: item, clientId: "") != nil
  }

  public func send(_ id: String) async {
    guard let item = open(id), canSend(item) else { return }
    await finish(id) { await desk.send(id) }
  }
  public func agree(_ id: String) async { await finish(id) { await desk.agree(id) } }
  public func keepOpen(_ id: String) async { await finish(id) { await desk.keepOpen(id) } }

  private func finish(_ id: String, _ answer: () async -> Void) async {
    guard let project = desk.current, let item = open(id), leaving.insert(id).inserted else {
      return
    }
    stage?.willSend(item)
    await answer()
    // Other cards may be shown by now.
    guard project == desk.current, leaving.contains(id) else { return }
    let hasArrived = desk.errors[id] == nil
    if hasArrived {
      chosen.remove(id)
      if inUse == id { inUse = nil }
    }
    let hasMore = !desk[draft: id].isEmpty
    let status = desk.status(of: id)
    if hasArrived, let status, status != .needsHuman, !hasMore || held?.id != id {
      restack(.sent(id, status)) {
        leaving.remove(id)
        if held?.id == id { letGo() }
      }
    } else {
      restack(.event) {
        leaving.remove(id)
        if hasArrived, !hasMore, held?.id == id { letGo() }
      }
      stage?.stays(id)
    }
  }

  private func open(_ id: String) -> Item? { (desk.needs + desk.working).first { $0.id == id } }

  /// The card to mark as the one Command+Return would send: there is something
  /// to send, and another card is open that could be meant.
  public var marked: String? {
    guard arrangement == .all, let inUse, let item = open(inUse), canSend(item),
      sections.flatMap(\.items).count(where: isUnfolded) > 1
    else { return nil }
    return inUse
  }

  /// Command+Return. Never for a card the human can't see; in the stack that is
  /// any but the front one.
  public func sendInUse() async {
    let front = slots.first.map(\.item.id).flatMap { chosen.contains($0) ? $0 : nil }
    guard let id = arrangement == .stack ? front : inUse, desk.onScreen.contains(id) else { return }
    await send(id)
  }

  // MARK: the web page

  /// Why the web page did not open, by the card it was asked from.
  public private(set) var webTrouble: [String: String] = [:]

  /// Opens the project's web page in the browser.
  public func openWebPage(from id: String) async {
    guard let project = desk.current else { return }
    webTrouble[id] = nil
    let trouble = await openPage(of: project)
    if project == desk.current { webTrouble[id] = trouble }
  }

  private func openPage(of project: String) async -> String? {
    do {
      let reply = try await hub.send(.link, in: project)
      let address = try? JSONDecoder().decode(LinkResult.self, from: reply).url
      guard let page = address.flatMap(localPage) else { throw HubError.unreadable }
      return browse(page) ? nil : "Your browser could not be opened."
    } catch {
      let error = error as? HubError ?? .unreadable
      return error.code == "gone"
        ? "asyncPrompts can't be reached. Try again." : error.inPlainWords
    }
  }
}
