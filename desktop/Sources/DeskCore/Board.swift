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
  private var earlier: [String: Int] = [:]

  public func isUnfolded(_ item: Item) -> Bool {
    item.status == .needsHuman || unfolded.contains(item.id)
  }
  public func fold(_ id: String) { unfolded.formSymmetricDifference([id]) }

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
  }

  // MARK: answering

  /// The card the human wrote or picked on last; Command+Return sends it.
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
    desk[draft: item.id].text = text
  }
  /// Writing in "Other" picks it, as on the web page.
  public func writeOther(_ text: String, on item: Item) {
    guard text != desk[draft: item.id].other else { return }
    use(item.id)
    desk[draft: item.id].other = text
    let isPicked = Answer.current(desk[draft: item.id], for: item).draft.picks.contains(
      Answer.other)
    if !isPicked, !text.allSatisfy(\.isWhitespace) { pick(Answer.other, on: item) }
  }

  public func canSend(_ item: Item) -> Bool {
    let draft = desk[draft: item.id]
    // "OK" to a result needs no words, but once is enough.
    guard item.status == .needsHuman || !draft.isEmpty, !desk.isSending(item.id) else {
      return false
    }
    return Answer.input(draft, for: item, clientId: "") != nil
  }

  public func send(_ id: String) async { await finish(id) { await desk.send(id) } }
  public func agree(_ id: String) async { await finish(id) { await desk.agree(id) } }
  public func keepOpen(_ id: String) async { await finish(id) { await desk.keepOpen(id) } }

  private func finish(_ id: String, _ answer: () async -> Void) async {
    await answer()
    if desk.errors[id] == nil, inUse == id { inUse = nil }
  }

  /// Command+Return. Never for a card the human can't see.
  public func sendInUse() async {
    guard let id = inUse, desk.onScreen.contains(id),
      let item = (desk.needs + desk.working).first(where: { $0.id == id }), canSend(item)
    else { return }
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
