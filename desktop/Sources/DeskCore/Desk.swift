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

  /// The session you picked for your messages; nil for the one active last.
  var picked: String?
  /// The last reply to your messages that you have seen, by project.
  public var seen: [String: Int] = [:]
  /// Told when you have seen another one, to keep it for the next start.
  @ObservationIgnored public var onSeen: ([String: Int]) -> Void = { _ in }

  private var cards: [String: Item] = [:]
  /// Every card's id, as created.
  private var order: [String] = []
  /// The version of each card since the last `cards` event; `.min` until it comes.
  @ObservationIgnored private var versions: [String: Int] = [:]
  /// Cards of this project that the hub has but that can't be shown: this app can't read
  /// them, or they never came.
  public private(set) var notShown: Set<String> = []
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

  /// Nil when there is no such card.
  func status(of id: String) -> Item.Status? { cards[id]?.status }

  private func all(_ status: Item.Status) -> [Item] {
    order.compactMap { cards[$0] }.filter { $0.status == status && $0.kind != .prompt }
  }
  /// Those that keep your messages (`Messages.swift`).
  var prompts: [Item] { order.compactMap { cards[$0] }.filter { $0.kind == .prompt } }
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
    case .cardUnreadable(current, let id?):
      // Its old text may no longer be what is asked, so it goes too. What you wrote stays.
      cards[id] = nil
      if versions[id] != nil { versions[id] = .min }
      notShown.insert(id)
    case .ready(current):
      let missing = versions.filter { $0.value == .min }.keys
      cards = cards.filter { !missing.contains($0.key) }
      notShown.formUnion(missing)
    case .missing(current): current = nil
    // Still on its way when the project was switched.
    case .session, .cards, .card, .cardUnreadable, .ready, .missing: break
    }
  }

  private func letGo() {
    listing += 1
    session = nil
    picked = nil
    cards = [:]
    order = []
    versions = [:]
    notShown = []
    matched = []
    notLoaded = []
    outdated = []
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
    notShown = []
    notLoaded = []
    failed = failed.filter {
      $0.key.project != current || $0.key.item == Drafts.message || listed.contains($0.key.item)
    }
    // A project whose file can't be read has no cards for now; its drafts wait.
    if projects.first(where: { $0.key == current })?.unreadable != true {
      drafts.removeAll(in: current, except: listed)
    }
  }

  private func take(_ item: Item) {
    guard let current else { return }
    if let version = versions[item.id] {
      guard item.version >= version else { return }
    } else {
      order.append(item.id)
    }
    versions[item.id] = item.version
    notShown.remove(item.id)

    var item = item
    // A brief card doesn't say whether it is pinned, and must not move for that.
    if item.isBrief && item.status != .resolved { item.pinned = cards[item.id]?.pinned }
    if item.isBrief, item.status == .resolved, onScreen.contains(item.id),
      let held = cards[item.id], !held.isBrief
    {
      // You may be reading it: its texts stay until the whole card comes.
      item = held.withNews(from: item)
      outdated.insert(item.id)
    } else {
      outdated.remove(item.id)
    }
    cards[item.id] = item
    if matches(item) { matched.insert(item.id) }
    if !item.isBrief { notLoaded.remove(item.id) }

    let key = CardKey(
      project: current, item: item.kind == .prompt ? Drafts.message : item.id)
    for attempt in drafts.attempts(current, key.item) where attempt.isShown(on: item) {
      arrived(attempt, key)
    }
    if item.status == .resolved, item.kind != .prompt {
      drafts.remove(current, item.id)
      failed[key] = nil
    }
    askIfBrief(item.id)
  }

  /// A card that came as a result, not as an event. It can be older than what
  /// an event has said since: about the card, or whether its session is gone.
  private func take(result item: Item, from listing: Int) {
    guard listing == self.listing else { return }
    var item = item
    if let held = cards[item.id], let version = versions[item.id] {
      let completes = item.version == version && !isWhole(held) && !item.isBrief
      guard item.version > version || completes else { return }
      item.ownerGone = held.ownerGone
    }
    take(item)
  }

  // MARK: whole cards

  /// The cards the human can see. The view keeps this up to date; brief ones
  /// among them are asked for whole, also when they turn brief later.
  @ObservationIgnored public var onScreen: Set<String> = [] {
    // Only the new ones: one that could not be loaded must not be asked for
    // each time another card comes or goes.
    didSet { for id in onScreen.subtracting(oldValue) { askIfBrief(id) } }
  }
  @ObservationIgnored private var asking: Set<CardKey> = []
  /// Cards on screen that could not be loaded whole.
  private var notLoaded: Set<String> = []

  /// Cards that came brief and show the texts they had before.
  @ObservationIgnored private var outdated: Set<String> = []

  private func isWhole(_ card: Item) -> Bool { !card.isBrief && !outdated.contains(card.id) }

  private func askIfBrief(_ id: String) {
    guard let current, onScreen.contains(id), let card = cards[id], !isWhole(card) else { return }
    let key = CardKey(project: current, item: id)
    guard asking.insert(key).inserted else { return }
    notLoaded.remove(id)
    Task.immediate { [listing] in
      let item = await whole(key)
      asking.remove(key)
      guard self.current == key.project else { return }
      if let item {
        take(result: item, from: listing)
      } else if listing == self.listing {
        // Not asked again by itself: that could go on for ever.
        if cards[id]?.isBrief == true { notLoaded.insert(id) }
        return
      }
      // Still brief if it changed, or the cards came afresh, in the meantime.
      askIfBrief(id)
    }
  }

  private func whole(_ key: CardKey) async -> Item? {
    guard let reply = try? await hub.send(.card(item: key.item), in: key.project),
      let item = try? JSONDecoder().decode(Item.self, from: reply)
    else { return nil }
    return item.isBrief ? nil : item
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

  /// The `clientId` each card waits for, until its reply or the card says it arrived.
  private var sending: [CardKey: String] = [:]
  /// Why an answer was not sent.
  private var failed: [CardKey: String] = [:]

  /// What went wrong, per card of this project, in plain words.
  public var errors: [String: String] {
    let loading = "This card couldn't be loaded."
    var errors = Dictionary(uniqueKeysWithValues: notLoaded.map { ($0, loading) })
    for (key, words) in failed where key.project == current { errors[key.item] = words }
    return errors
  }

  /// An answer to this card is on its way; another one waits for its reply.
  public func isSending(_ id: String) -> Bool {
    current.map { sending[CardKey(project: $0, item: id)] != nil } ?? false
  }

  /// Sends the card's draft, if there is something to send (`Answer.input`).
  public func send(_ id: String) async {
    guard let item = cards[id],
      let answer = Answer.input(self[draft: id], for: item, clientId: UUID().uuidString)
    else { return }
    await submit(id, Attempt(answer: answer))
  }

  /// Agrees to Claude's proposal to close the card.
  public func agree(_ id: String) async {
    guard proposal(id) != nil else { return }
    await submit(id, Attempt(closing: .accept))
  }

  /// Says no to it: with the draft's text as an answer, which also keeps the
  /// card open, or with a plain no.
  public func keepOpen(_ id: String) async {
    guard let item = proposal(id) else { return }
    if Answer.input(self[draft: id], for: item, clientId: "") != nil {
      await send(id)
    } else {
      await submit(id, Attempt(closing: .decline))
    }
  }

  private func proposal(_ id: String) -> Item? {
    cards[id].flatMap { $0.proposesToClose && !$0.isBrief && $0.status != .resolved ? $0 : nil }
  }

  func submit(_ id: String, _ new: Attempt) async {
    guard let current else { return }
    let key = CardKey(project: current, item: id)
    guard sending[key] == nil else { return }
    // The hub stores a `clientId` once, so saying the same again repeats the try
    // before: that may have arrived, and only its reply was lost.
    let before = drafts.attempts(current, id).first(where: new.saysTheSame)
    let attempt = before ?? new
    guard let action = attempt.action(on: id) else { return }
    sending[key] = attempt.clientId
    failed[key] = nil
    drafts.sending(attempt, key.project, id)
    let listing = listing
    do {
      let reply = try await hub.send(action, in: key.project)
      if sending[key] == attempt.clientId { arrived(attempt, key) }
      // If it can't be read, the event that comes with it brings the card.
      if let result = try? JSONDecoder().decode(CardResult.self, from: reply) {
        take(result: result.item, from: listing)
      }
    } catch {
      // Unless the card itself has shown in the meantime that it arrived.
      guard sending[key] == attempt.clientId else { return }
      sending[key] = nil
      refused(attempt, key, error as? HubError ?? .unreadable)
    }
  }

  private func arrived(_ attempt: Attempt, _ key: CardKey) {
    drafts.arrived(attempt, key.project, key.item)
    failed[key] = nil
    if sending[key] == attempt.clientId { sending[key] = nil }
  }

  private func refused(_ attempt: Attempt, _ key: CardKey, _ error: HubError) {
    if error.provesNothingArrived { drafts.refused(attempt, key.project, key.item) }
    if error.code == "conflict", let answer = attempt.answer,
      drafts[key.project, key.item].hasPick(of: answer)
    {
      drafts[key.project, key.item].dropPick()
    }
    // Its draft went when it was closed, so nothing can be tried again.
    let isClosed = key.project == current && cards[key.item]?.status == .resolved
    failed[key] =
      key.item == Drafts.message
      ? error.aboutMessages : (isClosed ? HubError.closed : error).inPlainWords
  }
}

extension HubError {
  fileprivate static let closed = HubError(code: "invalid_state", message: "The card is closed.")

  /// The hub looks for the `clientId` before it refuses with one of these, so
  /// no earlier try with it arrived either. The other codes don't tell.
  fileprivate var provesNothingArrived: Bool {
    ["not_found", "conflict", "invalid", "invalid_state", "too_long"].contains(code)
  }

  /// For the human, when it was not a card that was refused.
  var aboutMessages: String {
    switch code {
    case "not_found": "That Claude session has ended. Pick another."
    case "invalid_state":
      "No Claude session is open in this folder. Start one, then send again."
    default: inPlainWords
    }
  }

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

extension Item {
  /// This card with everything that a brief one says of it.
  fileprivate func withNews(from brief: Item) -> Item {
    var item = self
    item.kind = brief.kind
    item.title = brief.title
    item.humanTitle = brief.humanTitle
    item.status = brief.status
    item.ownerGone = brief.ownerGone
    item.agentPriority = brief.agentPriority
    item.humanPriority = brief.humanPriority
    item.resolution = brief.resolution
    item.updatedAt = brief.updatedAt
    item.version = brief.version
    return item
  }
}
