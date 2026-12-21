import Foundation
import Observation

/// What the human does with the cards in the window. Its buttons and keys, and
/// the app's own check, all go through here.
@MainActor @Observable public final class Board {
  @ObservationIgnored public let desk: Desk
  @ObservationIgnored private let hub: any HubSending
  /// Hands an address to the browser; false when that did not work.
  @ObservationIgnored private let browse: (URL) -> Bool

  public init(_ desk: Desk, hub: any HubSending, browse: @escaping (URL) -> Bool) {
    self.desk = desk
    self.hub = hub
    self.browse = browse
  }

  // MARK: folding

  /// Of the cards that don't wait for the human; those are always open.
  private var unfolded: Set<String> = []
  private var details: Set<String> = []
  /// The first message shown of a conversation (see `Talk`).
  private var talkStart: [String: Int] = [:]
  private var longTalks: Set<String> = []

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

  public func talk(on item: Item) -> Talk { Talk(item, from: talkStart[item.id]) }
  public func showEarlier(_ item: Item) {
    guard let first = talk(on: item).firstOfNextStep else { return }
    talkStart[item.id] = first
    if talk(on: item).shown.count > Talk.step { longTalks.insert(item.id) }
  }
  /// More than one step was shown when you last opened more of it. New messages
  /// don't change that: a long one is built in another way, and would jump.
  public func isLongTalk(_ id: String) -> Bool { longTalks.contains(id) }

  /// Another project is shown, or none.
  public func forget() {
    unfolded = []
    details = []
    talkStart = [:]
    longTalks = []
    held = nil
    inUse = nil
    webTrouble = [:]
  }

  /// Passes the event on to the desk.
  public func apply(_ event: HubEvent) {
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
  private struct Held {
    var id: String
    var section: String
    /// The cards above it in its section.
    var above: [String]
  }
  private var held: Held?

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
  public func use(_ id: String) { if inUse != id { inUse = id } }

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
    await answer()
    guard desk.errors[id] == nil else { return }
    if inUse == id { inUse = nil }
    if desk[draft: id].isEmpty { leave(id) }
  }

  private func open(_ id: String) -> Item? { (desk.needs + desk.working).first { $0.id == id } }

  /// The card to mark as the one Command+Return would send: there is something
  /// to send, and another card is open that could be meant.
  public var marked: String? {
    guard let inUse, let item = open(inUse), canSend(item),
      sections.flatMap(\.items).count(where: isUnfolded) > 1
    else { return nil }
    return inUse
  }

  /// Command+Return. Never for a card the human can't see.
  public func sendInUse() async {
    guard let id = inUse, desk.onScreen.contains(id) else { return }
    await send(id)
  }

  // MARK: the web page

  /// Why the web page did not open, by the card it was asked from.
  public private(set) var webTrouble: [String: String] = [:]

  /// Opens a link from a card's text: only a plain web address, nothing that could
  /// start an app or a file. If that fails the card says so.
  public func openLink(_ link: URL, from id: String) {
    if let address = LinkAddress(link) { webTrouble[id] = trouble(opening: address.url) }
  }

  /// Opens the project's web page in the browser.
  public func openWebPage(from id: String) async {
    guard let project = desk.current else { return }
    webTrouble[id] = nil
    let trouble = await openPage(of: project)
    if project == desk.current { webTrouble[id] = trouble }
  }

  /// Opens an address in the browser; says why that did not work, or nil.
  private func trouble(opening page: URL) -> String? {
    browse(page) ? nil : "Your browser could not be opened."
  }

  private func openPage(of project: String) async -> String? {
    do {
      let reply = try await hub.send(.link, in: project)
      let address = try? JSONDecoder().decode(LinkResult.self, from: reply).url
      guard let page = address.flatMap(localPage) else { throw HubError.unreadable }
      return trouble(opening: page)
    } catch {
      let error = error as? HubError ?? .unreadable
      return error.code == "gone"
        ? "asyncPrompts can't be reached. Try again." : error.inPlainWords
    }
  }
}
