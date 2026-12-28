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
    answerPlace: AnswerPlace = .below, browse: @escaping (URL) -> Bool
  ) {
    self.desk = desk
    self.hub = hub
    self.arrangement = arrangement
    self.answerPlace = answerPlace
    home = arrangement
    self.browse = browse
    desk.findFront = { [weak self] in
      guard let self else { return nil }
      // `self`: without it these are what the board began with.
      let front = self.arrangement == .stack ? slots.first?.item.id : inUse
      return front.flatMap(self.desk.project)
    }
  }

  // MARK: the stack (see BoardStack.swift)

  public internal(set) var arrangement: Arrangement
  /// Where a list behind an icon leads back to.
  public internal(set) var home: Arrangement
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
  /// The card you made big, as long as it is there; see `big`.
  var grown: String?
  /// Where every big card is answered.
  public internal(set) var answerPlace: AnswerPlace
  /// Told when you move it.
  @ObservationIgnored public var onAnswerPlace: ((AnswerPlace) -> Void)?
  /// Cards whose options you put out of the way.
  var optionless: Set<String> = []

  // MARK: where you were (see BoardPlaces.swift)

  /// How you left each project.
  @ObservationIgnored private var readings: [String: Reading] = [:]
  /// How you left this one, until all its cards have come again.
  @ObservationIgnored private var left: Reading?
  @ObservationIgnored var texts: [String: [Reader: CGFloat]] = [:]
  @ObservationIgnored var lists: [Arrangement: ListPlace] = [:]
  /// By the card's id, "/" and the field's name; "/message" is the message bar.
  @ObservationIgnored public var fields: [String: FieldPlace] = [:]
  /// Says how far down the list in the window is; nil: at its top.
  @ObservationIgnored public var findListPlace: (() -> ListPlace?)?

  // MARK: folding

  /// In a list every card is a line until you open it.
  private var unfolded: Set<String> = []
  private var details: Set<String> = []
  private var kept: [String: Talk.Kept] = [:]
  private var longTalks: Set<String> = []
  /// Answered cards whose options you want to see again.
  private var changing: Set<String> = []

  public func isUnfolded(_ item: Item) -> Bool { isUnfolded(id: item.id) }
  public func isUnfolded(id: String) -> Bool {
    unfolded.contains(id) || held.contains { $0.id == id }
  }
  public func fold(_ id: String) {
    if held.contains(where: { $0.id == id }) {
      restack(.left) { held.removeAll { $0.id == id } }
      unfolded.remove(id)
    } else {
      unfolded.formSymmetricDifference([id])
    }
  }

  public func hasDetailsOpen(_ id: String) -> Bool { details.contains(id) }
  public func foldDetails(_ id: String) { details.formSymmetricDifference([id]) }

  public func talk(on item: Item) -> Talk { Talk(item, keeping: kept[item.id]) }
  public func showEarlier(_ item: Item) {
    keep(talk(on: item).nextStep, of: item)
    if talk(on: item).shown.count > Talk.step { longTalks.insert(item.id) }
  }
  /// What is shown of the conversation now stays, with `more` of it.
  private func keep(_ more: [Int] = [], of item: Item) {
    let shown = talk(on: item).shown.map(\.seq)
    // One that is open stands with its buttons now, but in the text once answered.
    let proposal = item.proposesToClose ? item.thread.last { $0.event == .propose }?.seq : nil
    kept[item.id] = .init(
      seqs: Set(shown + more + [proposal].compactMap(\.self)), after: item.thread.last?.seq ?? 0)
  }
  /// More than one step was shown when you last opened more of it. New messages
  /// don't change that: a long one is built in another way, and would jump.
  public func isLongTalk(_ id: String) -> Bool { longTalks.contains(id) }

  /// Another project is shown, or none. What you opened and where you were comes
  /// back with `recall`.
  public func forget() {
    leaveList()
    if let project = desk.current { readings[project] = reading }
    left = nil
    texts = [:]
    lists = [:]
    fields = [:]
    unfolded = []
    details = []
    kept = [:]
    longTalks = []
    changing = []
    optionless = []
    held = []
    inUse = nil
    chosen = []
    webTrouble = [:]
    isComplete = false
    leaving = []
    grown = nil
    keys = KeyRule()
    stage?.cleared()
  }

  private var reading: Reading {
    // A card you read in the list is open there, until you leave its text.
    let open = arrangement == .stack ? unfolded : unfolded.union(holding)
    return Reading(
      unfolded: open, details: details, kept: kept, longTalks: longTalks, changing: changing,
      optionless: optionless, texts: texts, lists: lists, fields: fields, grown: left?.grown ?? grown,
      waiting: left?.waiting ?? Set(desk.needs.map(\.id)))
  }

  /// This project is shown again: all is as you left it.
  public func recall() {
    guard let project = desk.current, let reading = readings[project] else { return }
    unfolded = reading.unfolded
    details = reading.details
    kept = reading.kept
    longTalks = reading.longTalks
    changing = reading.changing
    optionless = reading.optionless
    texts = reading.texts
    lists = reading.lists
    fields = reading.fields
    left = reading
  }

  /// All cards have come, so what is missing is gone.
  private func settle() {
    isComplete = true
    var reading = reading
    reading.unfolded = unfolded
    reading.keep(only: Set((desk.needs + desk.working + desk.resolved).map(\.id)))
    unfolded = reading.unfolded
    details = reading.details
    kept = reading.kept
    longTalks = reading.longTalks
    changing = reading.changing
    optionless = reading.optionless
    texts = reading.texts
    fields = reading.fields
    guard let left else { return }
    self.left = nil
    for id in left.waiting where desk.status(of: id) != .needsHuman { hasMovedOn(id) }
    grown = left.grown
  }

  /// Passes the event on to the desk.
  public func apply(_ event: HubEvent) {
    restack(.event) {
      take(event)
      if case .ready(desk.current) = event { settle() }
    }
  }

  private func take(_ event: HubEvent) {
    if case .card(let project, let item) = event, let id = desk.id(of: item.id, in: project) {
      let waited = desk.status(of: id) == .needsHuman
      desk.apply(event)
      if waited, desk.status(of: id) != .needsHuman { hasMovedOn(id) }
    } else {
      desk.apply(event)
    }
    // Nothing is left to write on.
    if let cursor, desk.resolved.contains(where: { $0.id == cursor }) { letGo(cursor, \.hasCursor) }
    // In the list you may read on.
    if arrangement == .stack { letGoOfAll { id in desk.resolved.contains { $0.id == id } } }
  }

  /// It no longer waits for you, so it folds. Not with words that aren't sent: they
  /// would vanish while you write.
  private func hasMovedOn(_ id: String) {
    if desk[draft: id].isEmpty { unfolded.remove(id) }
  }

  // MARK: the list

  public struct Section: Equatable {
    public var title: String
    public var items: [Item]
  }

  /// A card with the cursor in it, or whose text is scrolled, and where it was when
  /// that began. In another place it would get a new view, and lose both.
  private struct Held {
    var id: String
    var section: String
    /// The cards above it in its section.
    var above: [String]
    var hasCursor = false
    var isRead = false
  }
  private var held: [Held] = []

  private func hold(_ id: String, _ why: WritableKeyPath<Held, Bool>) {
    if let index = held.firstIndex(where: { $0.id == id }) { return held[index][keyPath: why] = true }
    guard let section = sections.first(where: { $0.items.contains { $0.id == id } }) else { return }
    let above = section.items.prefix { $0.id != id }.map(\.id)
    var card = Held(id: id, section: section.title, above: above)
    card[keyPath: why] = true
    held.append(card)
  }
  private func letGo(_ id: String, _ why: WritableKeyPath<Held, Bool>) {
    guard let index = held.firstIndex(where: { $0.id == id }) else { return }
    held[index][keyPath: why] = false
    if !held[index].hasCursor, !held[index].isRead { held.remove(at: index) }
  }

  /// The cards the filter lets through; sections without any are left out.
  public var sections: [Section] {
    var sections = [
      Section(title: "Needs you", items: desk.needs.filter(desk.shows)),
      Section(title: "Claude is working", items: desk.working.filter(desk.shows)),
      Section(title: "Resolved", items: desk.resolved.filter(desk.shows)),
    ]
    for card in held {
      guard let item = sections.flatMap(\.items).first(where: { $0.id == card.id }) else { continue }
      for index in sections.indices {
        sections[index].items.removeAll { $0.id == card.id }
        guard sections[index].title == card.section else { continue }
        let last = sections[index].items.lastIndex { card.above.contains($0.id) }
        sections[index].items.insert(item, at: last.map { $0 + 1 } ?? 0)
      }
    }
    let only = [Arrangement.working: "Claude is working", .resolved: "Resolved"][arrangement]
    return sections.filter { !$0.items.isEmpty && (only == nil || only == $0.title) }
  }

  /// There is no card to see where you look now.
  public var isEmpty: Bool { arrangement == .stack ? slots.isEmpty : sections.isEmpty }

  /// They are no longer in front of you, whatever they were held for.
  func letGoOfAll(where isPast: (String) -> Bool) {
    if let cursor, isPast(cursor) { dropCursor() }
    held.removeAll { isPast($0.id) }
  }
  var holding: Set<String> { Set(held.map(\.id)) }

  /// The card was sent: it goes where it belongs, also when its text is scrolled.
  private func moveOn(_ id: String) {
    guard let index = held.firstIndex(where: { $0.id == id }) else { return }
    var card = held.remove(at: index)
    card.hasCursor = false
    // It belongs where it is: you may read on.
    let isAtHome = sections.contains { $0.title == card.section && $0.items.contains { $0.id == id } }
    if card.isRead, isAtHome { held.append(card) }
  }

  var cursor: String? { held.first(where: \.hasCursor)?.id }

  /// The cursor is in one of the card's fields now.
  public func enter(_ id: String) {
    guard cursor != id else { return }
    if let cursor { leave(cursor) }
    hold(id, \.hasCursor)
  }

  /// The cursor has left the card: it goes where it belongs.
  public func leave(_ id: String) {
    guard cursor == id else { return }
    restack(.left) { dropCursor() }
  }

  private func dropCursor() {
    guard let id = cursor else { return }
    letGo(id, \.hasCursor)
    // Words that aren't sent would vanish in a folded card.
    if !desk[draft: id].isEmpty { unfolded.insert(id) }
  }

  /// The window closes.
  func leaveAll() { if let cursor { leave(cursor) } }

  /// The text of the card is scrolled away from its top, or no longer.
  public func reads(_ id: String, _ isRead: Bool) {
    guard let item = card(id) else { return letGo(id, \.isRead) }
    if isRead {
      hold(id, \.isRead)
      if kept[id] == nil { keep(of: item) }
    } else if staysListed(item), held.contains(where: { $0.id == id && $0.isRead }) {
      letGo(id, \.isRead)
      // It may move now, but not close under your eyes.
      unfolded.insert(id)
    }
  }
  /// False where a card that you let go of would vanish: in the stack, and in a list
  /// behind an icon once it belongs elsewhere. There it stays until it is out of sight.
  private func staysListed(_ item: Item) -> Bool {
    switch arrangement {
    case .stack: false
    case .all: true
    case .working: item.status == .needsAgent
    case .resolved: item.status == .resolved
    }
  }
  /// The text of the card is no longer in the window, scrolled or not.
  /// A card that grew is still there, in another view.
  public func isGone(_ id: String) {
    if grown != id { restack(.left) { letGo(id, \.isRead) } }
  }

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

  /// The options are gone once you have answered them, until you want to change that.
  public func showsOptions(_ item: Item) -> Bool {
    if item.settled == nil || changing.contains(item.id) { return true }
    // What is picked and not sent must not be hidden.
    let draft = desk[draft: item.id]
    return !draft.picks.isEmpty || draft.verdict != nil || !draft.other.isEmpty
  }
  public func changeAnswer(_ id: String) {
    changing.insert(id)
    optionless.remove(id)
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
    guard item.status == .needsHuman || !draft.isEmpty, !desk.isSending(item.id),
      desk.adding(to: item.id) == 0
    else {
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

  /// Puts a card aside for later, or brings it back. What you wrote on it stays.
  public func putAside(_ id: String, _ later: Bool) async {
    guard let project = desk.current, let item = open(id), item.isPutAside != later,
      leaving.insert(id).inserted
    else { return }
    stage?.willSend(item)
    await desk.putAside(id, later)
    // Other cards may be shown by now.
    guard project == desk.current, leaving.contains(id) else { return }
    guard desk.errors[id] == nil else {
      restack(.event) { leaving.remove(id) }
      stage?.stays(id)
      return
    }
    restack(.putAside(id)) {
      leaving.remove(id)
      if grown == id { grown = nil }
      letGoOfAll { $0 == id }
    }
  }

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
      changing.remove(id)
      if inUse == id { inUse = nil }
    }
    let hasMore = !desk[draft: id].isEmpty
    let status = desk.status(of: id)
    if item.status == .needsHuman, status != .needsHuman { hasMovedOn(id) }
    if hasArrived, let status, status != .needsHuman, !hasMore || cursor != id {
      restack(.sent(id, status), hasMoved: status != item.status) {
        leaving.remove(id)
        if grown == id { grown = nil }
        if cursor == id { dropCursor() }
        moveOn(id)
      }
    } else {
      restack(.event) {
        leaving.remove(id)
        if hasArrived, !hasMore { moveOn(id) }
      }
      stage?.stays(id)
    }
  }

  private func open(_ id: String) -> Item? { (desk.needs + desk.working).first { $0.id == id } }
  public func card(_ id: String) -> Item? { open(id) ?? desk.resolved.first { $0.id == id } }

  /// The card to mark as the one Command+Return would send: there is something
  /// to send, and another card is open that could be meant.
  public var marked: String? {
    guard arrangement != .stack, big == nil, let inUse, let item = open(inUse), canSend(item),
      isUnfolded(item),
      sections.flatMap(\.items).count(where: isUnfolded) > 1
    else { return nil }
    return inUse
  }

  /// Command+Return. Never for a card the human can't see; in the stack that is
  /// any but the front one, and with a big card any other.
  public func sendInUse() async {
    let only = (big ?? slots.first?.item).flatMap { chosen.contains($0.id) ? $0.id : nil }
    guard let id = big != nil || arrangement == .stack ? only : inUse, desk.onScreen.contains(id)
    else { return }
    await send(id)
  }

  // MARK: the web page

  /// Why the web page did not open, by the card it was asked from.
  public private(set) var webTrouble: [String: String] = [:]

  /// In place of a card's id: asked for from the headline.
  public static let headline = ""

  /// Opens a link from a card's text: only a plain web address, nothing that could
  /// start an app or a file. If that fails the card says so.
  public func openLink(_ link: URL, from id: String) {
    if let address = LinkAddress(link) { webTrouble[id] = trouble(opening: address.url) }
  }

  /// Opens the web page of the card's project in the browser. From the headline that
  /// is the project of the first card that only the page can show.
  public func openWebPage(from id: String) async {
    let shown = desk.current
    let card = id == Self.headline ? desk.notShown.min() : id
    guard let project = card.flatMap(desk.project) ?? desk.partner else { return }
    webTrouble[id] = nil
    let trouble = await openPage(of: project)
    if shown == desk.current { webTrouble[id] = trouble }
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
