import Foundation
import Observation

extension Item {
  /// The human's own priority wins over Claude's.
  public var shownPriority: Int? { humanPriority ?? agentPriority?.level }

  /// Claude has answered what the human wrote here. A brief card can't tell.
  public var isNewFromClaude: Bool {
    status == .needsHuman && thread.contains { $0.author == .human }
  }

  /// The human put it aside, and it is still open.
  public var isPutAside: Bool { later == true && status != .resolved }
}

/// What the app knows: the projects, the cards of the one it shows, and what
/// the human is answering. Fed with the hub's events through `apply`.
@MainActor @Observable public final class Desk {
  struct CardKey: Hashable {
    var project: String
    var item: String
  }

  public private(set) var projects: [ProjectSummary] = []
  /// The project whose cards are shown, or `all`. Another one, or nil, lets go of them.
  /// Ask for the new one's cards with `HubLink.open`.
  public var current: String? {
    didSet { if current != oldValue { letGo() } }
  }
  /// The session of each project that is shown.
  private var sessions: [String: SessionInfo] = [:]

  /// Says which project the card in front of you is from, while all are shown.
  @ObservationIgnored var findFront: (() -> String?)?
  /// You are writing a message: it stays with the project it began with.
  public var isMessaging = false {
    didSet { if isMessaging != oldValue { talksTo = isMessaging ? partner : nil } }
  }
  private var talksTo: String?
  /// The project your messages go to.
  public var partner: String? { isAll ? talksTo ?? findFront?() ?? home : current }

  /// The session you picked for your messages; nil for the one active last.
  var picked: String?
  /// The last reply to your messages that you have seen, by project.
  public var seen: [String: Int] = [:]
  /// Told when you have seen another one, to keep it for the next start.
  @ObservationIgnored public var onSeen: ([String: Int]) -> Void = { _ in }

  // MARK: every project at once

  /// In place of a project's key: every project. No project can have it.
  public nonisolated static let all = "*"
  public var isAll: Bool { current == Self.all }
  /// The hub is from before it could send every project's cards.
  public private(set) var hasNoAll = false
  /// The project shown last, while all are.
  @ObservationIgnored var home: String?

  /// A card's id in this app, from its own project's: with every project shown it
  /// begins with the project's key and "/", which neither can hold. Nil for a
  /// project that is not shown.
  func id(of item: String, in project: String) -> String? {
    if isAll { return project == Self.all ? nil : project + "/" + item }
    return project == current ? item : nil
  }
  func key(of id: String) -> CardKey? {
    if id == Drafts.message { return partner.map { CardKey(project: $0, item: id) } }
    guard isAll else { return current.map { CardKey(project: $0, item: id) } }
    guard let slash = id.firstIndex(of: "/") else { return nil }
    return CardKey(project: String(id[..<slash]), item: String(id[id.index(after: slash)...]))
  }

  public func project(of id: String) -> String? { key(of: id)?.project }
  /// To say on the card where it is from; nil while one project is shown.
  public func projectName(of id: String) -> String? {
    guard isAll, let key = project(of: id) else { return nil }
    return projects.first { $0.key == key }?.name
  }
  public func session(of id: String) -> SessionInfo? { project(of: id).flatMap { sessions[$0] } }

  // MARK: its cards

  private var cards: [String: Item] = [:]
  /// Every card's id, as created, by project.
  private var orders: [String: [String]] = [:]
  private var order: [String] {
    isAll
      ? projects.flatMap { orders[$0.key] ?? [] } : current.flatMap { orders[$0] } ?? []
  }
  /// The version of each card since the last `cards` event; `.min` until it comes.
  @ObservationIgnored private var versions: [String: Int] = [:]
  /// Cards of this project that the hub has but that can't be shown: this app can't read
  /// them, or they never came.
  public private(set) var notShown: Set<String> = []
  /// Counts `cards` events and changes of project, to tell results from before.
  private struct Listing: Equatable { var change = 0, list = 0 }
  @ObservationIgnored private var changes = 0
  @ObservationIgnored private var lists: [String: Int] = [:]
  private func listing(of project: String) -> Listing {
    Listing(change: changes, list: lists[project] ?? 0)
  }

  let hub: any HubSending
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
  var prompts: [Item] {
    partner.flatMap { orders[$0] }?.compactMap { cards[$0] }.filter { $0.kind == .prompt } ?? []
  }
  private func pinnedFirst(_ status: Item.Status) -> [Item] {
    let items = all(status)
    return items.filter { $0.pinned == true } + items.filter { $0.pinned != true }
  }

  /// In the filter: the cards you put aside. They show with nothing else.
  public nonisolated static let later = -1
  public var putAside: [Item] { (needs + working).filter(\.isPutAside) }

  /// In the filter: the cards Claude wants to close, if you agree.
  public nonisolated static let review = -2
  public var toReview: [Item] { (needs + working).filter { $0.proposesToClose && !$0.isPutAside } }

  /// The priorities to show, 1 to 3, `later` and `review`. A card without one goes with 3:
  /// Claude can't post one, but a file from before that rule may still hold it.
  /// Empty: all of one project that aren't put aside, but none of every project.
  public var filter: Set<Int> = [] {
    didSet { if filter != oldValue { matched = Set(cards.values.filter(matches).map(\.id)) } }
  }
  /// Cards that fit the filter at some time since it was set.
  @ObservationIgnored private var matched: Set<String> = []

  private func matches(_ item: Item) -> Bool {
    if item.isPutAside { return filter.contains(Self.later) }
    if filter.isEmpty { return !isAll }
    if filter.contains(Self.review), item.status != .resolved, item.proposesToClose { return true }
    return filter.contains(item.shownPriority ?? 3)
  }

  /// Whether the filter lets this card through. Once it did, it does until the
  /// filter changes, so no card vanishes while the human is at it. But one they put
  /// aside goes at once, and so does one they bring back from there.
  public func shows(_ item: Item) -> Bool {
    if matches(item) { return true }
    return !item.isPutAside && filter != [Self.later] && matched.contains(item.id)
  }

  // MARK: what the hub says

  public func apply(_ event: HubEvent) {
    switch event {
    case .projects(let list):
      projects = list
      if isAll { letGo(of: Set(orders.keys).subtracting(list.map(\.key))) }
    case .session(let project, let info) where isShown(project): sessions[project] = info
    case .cards(let project, let ids) where isShown(project): startAfresh(project, with: ids)
    case .card(let project, let item) where isShown(project): take(item, in: project)
    case .cardUnreadable(let project, let item?):
      guard let id = id(of: item, in: project) else { return }
      // Its old text may no longer be what is asked, so it goes too. What you wrote stays.
      cards[id] = nil
      if versions[id] != nil { versions[id] = .min }
      notShown.insert(id)
    case .ready(Self.all): hasNoAll = false
    case .ready(let project) where isShown(project):
      let missing = orders[project, default: []].filter { versions[$0] == .min }
      for id in missing { cards[id] = nil }
      notShown.formUnion(missing)
    case .missing(Self.all): if isAll { hasNoAll = true }
    case .missing(current): current = nil
    // Still on its way when the project was switched.
    case .session, .cards, .card, .cardUnreadable, .ready, .missing: break
    }
  }

  private func isShown(_ project: String) -> Bool { id(of: "", in: project) != nil }

  /// Projects that are gone, while every one is shown.
  private func letGo(of gone: Set<String>) {
    for project in gone {
      let ids = orders.removeValue(forKey: project) ?? []
      for id in ids { (cards[id], versions[id]) = (nil, nil) }
      notShown.subtract(ids)
      notLoaded.subtract(ids)
      sessions[project] = nil
      lists[project, default: 0] += 1
    }
  }

  private func letGo() {
    changes += 1
    hasNoAll = false
    sessions = [:]
    picked = nil
    cards = [:]
    orders = [:]
    versions = [:]
    notShown = []
    matched = []
    notLoaded = []
    outdated = []
    onScreen = []
  }

  /// The cards held stay until their new version comes, so that nothing
  /// flickers or loses its place; but whatever comes counts as newer.
  private func startAfresh(_ project: String, with items: [String]) {
    lists[project, default: 0] += 1
    let ids = items.compactMap { id(of: $0, in: project) }
    let before = orders.updateValue(ids, forKey: project) ?? []
    for id in Set(before).subtracting(ids) { (cards[id], versions[id]) = (nil, nil) }
    for id in ids { versions[id] = .min }
    let own = Set(before + ids)
    // One that can't be read may never have been listed.
    notShown = notShown.filter { !own.contains($0) && self.project(of: $0) != project }
    notLoaded.subtract(own)
    let listed = Set(items)
    failed = failed.filter {
      $0.key.project != project || $0.key.item == Drafts.message || listed.contains($0.key.item)
    }
    // A project whose file can't be read has no cards for now; its drafts wait.
    if projects.first(where: { $0.key == project })?.unreadable != true {
      drafts.removeAll(in: project, except: listed)
    }
  }

  /// `item` as the hub sent it, with its own id.
  private func take(_ item: Item, in project: String) {
    guard let id = id(of: item.id, in: project) else { return }
    let key = CardKey(project: project, item: item.kind == .prompt ? Drafts.message : item.id)
    var item = item
    item.id = id
    if let version = versions[item.id] {
      guard item.version >= version else { return }
    } else {
      orders[project, default: []].append(item.id)
    }
    versions[item.id] = item.version
    notShown.remove(item.id)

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

    for attempt in drafts.attempts(project, key.item) where attempt.isShown(on: item) {
      arrived(attempt, key)
    }
    if item.status == .resolved, item.kind != .prompt {
      giveBack(drafts[project, key.item].pictures, to: project)
      drafts.remove(project, key.item)
      failed[key] = nil
    }
    askIfBrief(item.id)
  }

  /// A card that came as a result, not as an event. It can be older than what
  /// an event has said since: about the card, or whether its session is gone.
  private func take(result item: Item, in project: String, from listing: Listing) {
    guard listing == self.listing(of: project), let id = id(of: item.id, in: project) else {
      return
    }
    var item = item
    if let held = cards[id], let version = versions[id] {
      let completes = item.version == version && !isWhole(held) && !item.isBrief
      guard item.version > version || completes else { return }
      item.ownerGone = held.ownerGone
    }
    take(item, in: project)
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
    guard onScreen.contains(id), let card = cards[id], !isWhole(card), let key = key(of: id)
    else { return }
    guard asking.insert(key).inserted else { return }
    notLoaded.remove(id)
    Task.immediate { [listing = listing(of: key.project)] in
      let item = await whole(key)
      asking.remove(key)
      guard let id = self.id(of: key.item, in: key.project) else { return }
      if let item {
        take(result: item, in: key.project, from: listing)
      } else if listing == self.listing(of: key.project) {
        // Not asked again by itself: that could go on for ever.
        if let card = cards[id], !isWhole(card) { notLoaded.insert(id) }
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
    get { key(of: id).map { drafts[$0.project, $0.item] } ?? Draft() }
    set {
      // A field may write once more as its card closes or leaves.
      guard let key = key(of: id), let item = cards[id], item.status != .resolved else { return }
      if !newValue.hasSamePick(as: drafts[key.project, key.item]) { failed[key] = nil }
      drafts[key.project, key.item] = newValue
    }
  }

  /// The `clientId` each card waits for, until its reply or the card says it arrived.
  private var sending: [CardKey: String] = [:]
  /// Why an answer was not sent, or a picture not added to it.
  var failed: [CardKey: String] = [:]
  /// Pasted pictures on their way to the hub, the first one now (`Pasting.swift`).
  var pasted: [(key: CardKey, picture: PastedPicture)] = []

  /// What went wrong, per card that is shown, in plain words.
  public var errors: [String: String] {
    var errors = Dictionary(
      uniqueKeysWithValues: notLoaded.map { id in
        let isOld = cards[id]?.isBrief == false
        return (id, "\(isOld ? "The latest text of this card" : "This card") couldn't be loaded.")
      })
    for (key, words) in failed {
      if key.item == Drafts.message {
        if key.project == partner { errors[key.item] = words }
      } else if let id = id(of: key.item, in: key.project) {
        errors[id] = words
      }
    }
    return errors
  }

  /// An answer to this card is on its way; another one waits for its reply.
  public func isSending(_ id: String) -> Bool {
    key(of: id).map { sending[$0] != nil } ?? false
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

  /// Puts a card aside for later, or brings it back.
  func putAside(_ id: String, _ later: Bool) async {
    await change(id) { .later(item: $0, later) }
  }

  /// Does what the card offers for an answer that waits.
  public func help(_ id: String, _ help: AnswerStatus.Help) async {
    await change(id) { help == .handOver ? .handOver(item: $0) : .deliverNow }
  }

  /// The hub may be older than what is asked here, and refuse it as `invalid`.
  private func change(_ id: String, _ action: (_ item: String) -> DeskAction) async {
    guard let key = key(of: id), sending[key] == nil else { return }
    failed[key] = nil
    let listing = listing(of: key.project)
    do {
      let reply = try await hub.send(action(key.item), in: key.project)
      if let result = try? JSONDecoder().decode(CardResult.self, from: reply) {
        take(result: result.item, in: key.project, from: listing)
      }
    } catch {
      let error = error as? HubError ?? .unreadable
      switch error.code {
      case "invalid": failed[key] = TabStatus(hub: .hubTooOld).note
      case "gone": failed[key] = "asyncPrompts can't be reached. Try again."
      default: failed[key] = error.inPlainWords
      }
    }
  }

  func submit(_ id: String, _ new: Attempt) async {
    guard let key = key(of: id), sending[key] == nil else { return }
    // The hub stores a `clientId` once, so saying the same again repeats the try
    // before: that may have arrived, and only its reply was lost.
    let before = drafts.attempts(key.project, key.item).first(where: new.saysTheSame)
    let attempt = before ?? new
    guard let action = attempt.action(on: key.item) else { return }
    sending[key] = attempt.clientId
    failed[key] = nil
    drafts.sending(attempt, key.project, key.item)
    let listing = listing(of: key.project)
    do {
      let reply = try await hub.send(action, in: key.project)
      if sending[key] == attempt.clientId { arrived(attempt, key) }
      // If it can't be read, the event that comes with it brings the card.
      if let result = try? JSONDecoder().decode(CardResult.self, from: reply) {
        take(result: result.item, in: key.project, from: listing)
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
    let id = id(of: key.item, in: key.project)
    let isClosed = id.flatMap { cards[$0] }?.status == .resolved
    if error.code == "invalid", attempt.answer?.attachments != nil {
      failed[key] = Self.pictureRefused
      return
    }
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
