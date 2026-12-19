import Foundation
import Observation

extension Item {
  /// The human's own priority wins over Claude's.
  public var shownPriority: Int? { humanPriority ?? agentPriority?.level }

  /// Claude has answered what the human wrote here. A brief card can't tell.
  public var isNewFromClaude: Bool {
    status == .needsHuman && thread.contains { $0.author == .human }
  }
}

/// What the app knows: the projects, the cards of the one it shows, and what
/// the human is answering. Fed with the hub's events through `apply`.
@MainActor @Observable public final class Desk {
  private struct CardKey: Hashable {
    var project: String
    var item: String
  }

  public private(set) var projects: [ProjectSummary] = []
  /// The project whose cards are shown. Another one, or nil, lets go of them.
  /// Ask for the new one's cards with `HubLink.open`.
  public var current: String? {
    didSet { if current != oldValue { letGo() } }
  }
  public private(set) var session: SessionInfo?

  private var cards: [String: Item] = [:]
  /// Every card's id, as created.
  private var order: [String] = []
  /// The version of each card since the last `cards` event; `.min` until it comes.
  @ObservationIgnored private var versions: [String: Int] = [:]
  /// Counts `cards` events and changes of project, to tell results from before.
  @ObservationIgnored private var listing = 0

  private let hub: any HubSending
  public let drafts: Drafts

  public init(hub: any HubSending, drafts: Drafts) {
    self.hub = hub
    self.drafts = drafts
  }

  // MARK: what is shown

  /// Cards that wait for the human: pinned ones first, then as created.
  /// Never filtered; see `shows`.
  public var needs: [Item] { pinnedFirst(.needsHuman) }
  /// Cards that wait for Claude, in the same order.
  public var working: [Item] { pinnedFirst(.needsAgent) }
  /// Closed cards, the last one first.
  public var resolved: [Item] {
    func closedAt(_ item: Item) -> Int { item.resolution.at ?? item.updatedAt }
    return all(.resolved).sorted { closedAt($0) > closedAt($1) }
  }

  private func all(_ status: Item.Status) -> [Item] {
    order.compactMap { cards[$0] }.filter { $0.status == status }
  }
  private func pinnedFirst(_ status: Item.Status) -> [Item] {
    let items = all(status)
    return items.filter { $0.pinned == true } + items.filter { $0.pinned != true }
  }

  /// The priorities to show: 1, 2, 3, and 0 for cards without one. Empty: all.
  public var filter: Set<Int> = [] {
    didSet { if filter != oldValue { matched = Set(cards.values.filter(matches).map(\.id)) } }
  }
  /// Cards that fit the filter at some time since it was set.
  @ObservationIgnored private var matched: Set<String> = []

  private func matches(_ item: Item) -> Bool {
    filter.isEmpty || filter.contains(item.shownPriority ?? 0)
  }

  /// Whether the filter lets this card through. Once it did, it does until the
  /// filter changes, so no card vanishes while the human is at it.
  public func shows(_ item: Item) -> Bool { matches(item) || matched.contains(item.id) }

  // MARK: what the hub says

  public func apply(_ event: HubEvent) {
    switch event {
    case .projects(let list): projects = list
    case .session(current, let info): session = info
    case .cards(current, let ids): startAfresh(with: ids)
    case .card(current, let item): take(item)
    case .ready(current): cards = cards.filter { versions[$0.key] != .min }
    case .missing(current): current = nil
    // Still on its way when the project was switched.
    case .session, .cards, .card, .ready, .missing: break
    }
  }

  private func letGo() {
    listing += 1
    session = nil
    cards = [:]
    order = []
    versions = [:]
    matched = []
    notLoaded = [:]
    onScreen = []
  }

  /// The cards held stay until their new version comes, so that nothing
  /// flickers or loses its place; but whatever comes counts as newer.
  private func startAfresh(with ids: [String]) {
    guard let current else { return }
    listing += 1
    let listed = Set(ids)
    order = ids
    versions = Dictionary(uniqueKeysWithValues: listed.map { ($0, .min) })
    cards = cards.filter { listed.contains($0.key) }
    notLoaded = [:]
    failed = failed.filter { $0.key.project != current || listed.contains($0.key.item) }
    // A project whose file can't be read has no cards for now; its drafts wait.
    if projects.first(where: { $0.key == current })?.unreadable != true {
      drafts.removeAll(in: current, except: listed)
    }
  }

  private func take(_ item: Item) {
    // What the human wrote in the web page's prompt bar is not a card to answer.
    guard let current, item.kind != .prompt else { return }
    if let version = versions[item.id] {
      guard item.version >= version else { return }
    } else {
      order.append(item.id)
    }
    versions[item.id] = item.version

    var item = item
    // A brief card doesn't say whether it is pinned, and must not move for that.
    if item.isBrief && item.status != .resolved { item.pinned = cards[item.id]?.pinned }
    cards[item.id] = item
    if matches(item) { matched.insert(item.id) }
    if !item.isBrief { notLoaded[item.id] = nil }

    if let attempt = drafts.attempt(current, item.id),
      item.thread.contains(where: { $0.clientId == attempt.clientId })
    {
      arrived(CardKey(project: current, item: item.id))
    }
    if item.status == .resolved {
      drafts.remove(current, item.id)
      failed[CardKey(project: current, item: item.id)] = nil
    }
    askIfBrief(item.id)
  }

  /// A card that came as a result, not as an event. It can be older than what
  /// an event has said since: about the card, or whether its session is gone.
  private func take(result item: Item, from listing: Int) {
    guard listing == self.listing else { return }
    var item = item
    if let held = cards[item.id], let version = versions[item.id] {
      let completes = item.version == version && held.isBrief && !item.isBrief
      guard item.version > version || completes else { return }
      item.ownerGone = held.ownerGone
    }
    take(item)
  }

  // MARK: whole cards

  /// The cards the human can see. The view keeps this up to date; brief ones
  /// among them are asked for whole, also when they turn brief later.
  @ObservationIgnored public var onScreen: Set<String> = [] {
    didSet { for id in onScreen { askIfBrief(id) } }
  }
  @ObservationIgnored private var asking: Set<CardKey> = []
  /// Why a card on screen could not be loaded whole.
  private var notLoaded: [String: String] = [:]

  private func askIfBrief(_ id: String) {
    guard let current, onScreen.contains(id), cards[id]?.isBrief == true else { return }
    let key = CardKey(project: current, item: id)
    guard asking.insert(key).inserted else { return }
    notLoaded[id] = nil
    Task.immediate { [listing] in
      let result = await whole(key)
      asking.remove(key)
      guard self.current == key.project else { return }
      switch result {
      case .failure(let error) where listing == self.listing:
        // Not asked again by itself: that could go on for ever.
        if cards[id]?.isBrief == true { notLoaded[id] = error.inPlainWords }
        return
      case .failure: break
      case .success(let item): take(result: item, from: listing)
      }
      // Still brief if it changed, or the cards came afresh, in the meantime.
      askIfBrief(id)
    }
  }

  private func whole(_ key: CardKey) async -> Result<Item, HubError> {
    do {
      let reply = try await hub.send(.card(item: key.item), in: key.project)
      let item = try JSONDecoder().decode(Item.self, from: reply)
      return item.isBrief ? .failure(.unreadable) : .success(item)
    } catch {
      return .failure(error as? HubError ?? .unreadable)
    }
  }

  // MARK: answering

  /// What the human entered on a card of this project and has not sent. Show
  /// it as `Answer.current` gives it, and change picks with `Answer.toggle`.
  public subscript(draft id: String) -> Draft {
    get { current.map { drafts[$0, id] } ?? Draft() }
    set {
      // A field may write once more as its card closes or leaves.
      guard let current, let item = cards[id], item.status != .resolved else { return }
      if !newValue.hasSamePick(as: drafts[current, id]) {
        failed[CardKey(project: current, item: id)] = nil
      }
      drafts[current, id] = newValue
    }
  }

  private var sending: Set<CardKey> = []
  /// Why an answer was not sent.
  private var failed: [CardKey: String] = [:]

  /// What went wrong, per card of this project, in plain words.
  public var errors: [String: String] {
    var errors = notLoaded
    for (key, words) in failed where key.project == current { errors[key.item] = words }
    return errors
  }

  /// An answer to this card is on its way; another one waits for its reply.
  public func isSending(_ id: String) -> Bool {
    current.map { sending.contains(CardKey(project: $0, item: id)) } ?? false
  }

  /// Sends the card's draft, if there is something to send (`Answer.input`).
  public func send(_ id: String) async {
    guard let item = cards[id] else { return }
    let draft = self[draft: id]
    await submit(id) { clientId in
      Answer.input(draft, for: item, clientId: clientId).map { .reply(item: id, $0) }
    }
  }

  /// Agrees to Claude's proposal to close the card.
  public func agree(_ id: String) async {
    guard proposal(id) != nil else { return }
    await submit(id, .accept) { .resolve(item: id, .accept, clientId: $0) }
  }

  /// Says no to it: with the draft's text as an answer, which also keeps the
  /// card open, or with a plain no.
  public func keepOpen(_ id: String) async {
    guard let item = proposal(id) else { return }
    if Answer.input(self[draft: id], for: item, clientId: "") != nil {
      await send(id)
    } else {
      await submit(id, .decline) { .resolve(item: id, .decline, clientId: $0) }
    }
  }

  private func proposal(_ id: String) -> Item? {
    cards[id].flatMap { $0.proposesToClose && !$0.isBrief && $0.status != .resolved ? $0 : nil }
  }

  private func submit(
    _ id: String, _ closing: DeskAction.Closing? = nil, _ action: (String) -> DeskAction?
  ) async {
    guard let current else { return }
    let key = CardKey(project: current, item: id)
    let attempt = nextAttempt(key, closing)
    guard !sending.contains(key), let action = action(attempt.clientId) else { return }
    sending.insert(key)
    defer { sending.remove(key) }
    failed[key] = nil
    drafts.sending(attempt, key.project, id)
    let listing = listing
    do {
      let reply = try await hub.send(action, in: key.project)
      arrived(key)
      // If it can't be read, the event that comes with it brings the card.
      if let result = try? JSONDecoder().decode(CardResult.self, from: reply) {
        take(result: result.item, from: listing)
      }
    } catch {
      refused(attempt, key, error as? HubError ?? .unreadable)
    }
  }

  /// The hub stores a `clientId` once, so while nothing changed a new try is
  /// the last one again: that may have arrived, and only its reply was lost.
  private func nextAttempt(_ key: CardKey, _ closing: DeskAction.Closing?) -> Attempt {
    let draft = drafts[key.project, key.item]
    if let last = drafts.attempt(key.project, key.item), last.closing == closing,
      last.draft == draft
    {
      return last
    }
    return Attempt(clientId: UUID().uuidString, closing: closing, draft: draft)
  }

  private func arrived(_ key: CardKey) {
    drafts.arrived(key.project, key.item)
    failed[key] = nil
  }

  private func refused(_ attempt: Attempt, _ key: CardKey, _ error: HubError) {
    // The connection ended after the card itself had shown that it arrived.
    if error.code == "gone" && drafts.attempt(key.project, key.item) != attempt { return }
    if error.code == "conflict" {
      var draft = drafts[key.project, key.item]
      if draft.hasSamePick(as: attempt.draft) { draft.dropPick() }
      drafts[key.project, key.item] = draft
    }
    failed[key] = error.inPlainWords
  }
}

extension HubError {
  /// For the human; `message` is for the log.
  var inPlainWords: String {
    switch code {
    case "gone": "asyncPrompts can't be reached. What you wrote is kept; try again."
    case "conflict": "Claude changed this card. Check it and answer again."
    case "not_found": "This card is no longer there."
    case "invalid": "This can't be sent as it is. It may be too long."
    case "invalid_state": "This card can't take that any more. It may be closed or full."
    case "rate_limited": "That was a lot at once. Wait a moment and try again."
    case "version": "This app and asyncPrompts don't fit together. Build the app again."
    case "internal": "Something went wrong in asyncPrompts. Try again."
    case "unreadable": "asyncPrompts sent something this app can't read. Try again."
    case "too_long": "This is too long to send. Make it shorter."
    case "path_too_long": "asyncPrompts' folder is too deep for macOS to connect to it."
    default: "That didn't work. Try again."
    }
  }
}
