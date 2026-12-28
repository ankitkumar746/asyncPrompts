import DeskCore
import Foundation
import Observation
import SwiftUI

/// What the views of one window share, besides the desk.
@Observable final class WindowParts {
  let board: Board
  let visit: Visit
  let sight: Sight
  let pictures: Pictures
  /// Closes the window.
  @ObservationIgnored var close: () -> Void = {}
  /// Open the links in each card's text. Each made once, or every link in sight
  /// would be drawn again with each key.
  @ObservationIgnored private var openLinks: [String: OpenURLAction] = [:]
  /// The one whose address is shown now.
  @ObservationIgnored var namedLink: LinkAddress?
  /// What the pictures and the cards of a turn say.
  @ObservationIgnored let texts = SharedTexts()
  /// Not shown, so a change draws nothing again.
  @ObservationIgnored var moves = ListMoves()
  @ObservationIgnored var headings = HeadingClicks()
  /// Cards you clicked once, until they fold.
  @ObservationIgnored private var folding: [String: Task<Void, Never>] = [:]
  /// Lets the clicks that follow a double-click do nothing.
  @ObservationIgnored var ignoreMoreClicks: () -> Void = {}
  /// The cards of the stack move as pictures now, and the real ones are hidden.
  var isMoving = false
  /// The stack before it turned, while its real cards are not built anew yet.
  var old: [Slot]?
  /// How much there is of the new front card, which is still hidden.
  enum Built { case top, texts, all }
  var built = Built.all
  /// What you see is not the stack as it is now.
  var isTurning: Bool { isMoving || old != nil }
  /// Something whose place in the window is needed for a motion.
  enum Spot: Hashable {
    /// The room of the stack, below the edges of the cards behind.
    case stack
    case front, working, resolved
    /// What an info box explains, and the box itself.
    case info(InfoSpot), box
    /// The keys that work here, at the bottom.
    case keys
    /// The open message bar, with your messages.
    case bar
    /// The list, and a card in it.
    case list, card(String)
    /// A picture on a card.
    case picture(Pictures.Key)
    /// The one that is enlarged.
    case enlarged
    /// The big card, and its text.
    case big, bigText
    /// "Scroll to end", on a card with a long text.
    case toEnd(String)
  }
  /// From the window's upper left corner.
  @ObservationIgnored var places: [Spot: CGRect] = [:]
  /// The info boxes' own, by what they explain.
  var infoPlaces: [InfoSpot: CGRect] {
    var found: [InfoSpot: CGRect] = [:]
    for case (.info(let spot), let place) in places {
      // Of a card's own, only what is in sight: the big card covers the others.
      guard case .created(_, _, let isBig) = spot else {
        found[spot] = place
        continue
      }
      let room = isBig || board.arrangement == .stack ? place : places[.list] ?? .null
      if isBig == (board.big != nil), room.contains(place) { found[spot] = place }
    }
    found[.working] = places[.working]
    found[.resolved] = places[.resolved]
    return found
  }
  @ObservationIgnored let tips = Tips()
  /// The list of projects is open.
  var isChoosing = false {
    didSet { if isChoosing { tips.hide() } }
  }
  /// The message bar is open, and your messages over it.
  private(set) var isWriting = false { didSet { board.desk.isMessaging = isWriting } }
  var showsMessages = false {
    didSet { if showsMessages { board.desk.sawReplies() } }
  }
  /// The list of sessions a message can go to is open.
  var isPicking = false
  /// The card a message led to, until the list has scrolled there.
  var found: String?
  /// How many views of each card of the list are there now. `places` also holds
  /// where the others were.
  @ObservationIgnored var laidOut: [String: Int] = [:]
  /// Where the list goes back to, until it is there.
  @ObservationIgnored var returning: ListPlace?
  @ObservationIgnored var comingBack: Task<Void, Never>?
  /// Scrolls the list by so many points.
  @ObservationIgnored var moveList: (CGFloat) -> Void = { _ in }
  /// The picture that lies over everything else.
  var enlarged: Enlarged?
  /// How often the cards were asked for again; each time a wave runs.
  private(set) var waves = 0
  /// Cards being sent, by where they were: they count there until they land.
  private var sent: [String: Item.Status] = [:]
  /// Those in the air.
  @ObservationIgnored private(set) var flights: [String: Task<Void, Never>] = [:]
  /// How many have landed on each icon.
  private(set) var turns = 0
  private(set) var ticks = 0
  /// The option picked last with a key, to bring into sight.
  var pickedByKey: String?
  /// Takes the cursor out of its field, which then hands over letters that are
  /// still being put together.
  @ObservationIgnored var releaseField: () -> Void = {}
  /// "Reduce motion" is on. The app's own check can change it.
  @ObservationIgnored var isCalm = {
    NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
  }
  /// The cards are dark; `chooseShade` changes it.
  var isDark = Type.isDark
  @ObservationIgnored var chooseShade: (Shade) -> Void = { _ in }
  /// What the tab knows of the hub.
  var hub: TabStatus.Hub

  /// How far the list's cards reach into the dark stretch above the line.
  var reach: CGFloat = 0
  /// 0 at the top of the list, 1 once its cards run under the bar.
  var under: CGFloat = 0

  init(_ board: Board, visit: Visit, pictures: Pictures, hub: TabStatus.Hub) {
    self.board = board
    self.visit = visit
    self.pictures = pictures
    self.hub = hub
    sight = Sight(board.desk)
  }

  /// For a card by its id, also one of another project: the board knows which is shown.
  func openLink(from id: String) -> OpenURLAction {
    if let made = openLinks[id] { return made }
    let action = OpenURLAction { [board] link in
      board.openLink(link, from: id)
      return .handled
    }
    openLinks[id] = action
    return action
  }

  // MARK: what takes the card you may be writing on out of sight

  func show(_ project: String) {
    releaseField()
    visit.show(project)
  }
  /// The cards of every project, or of one again.
  func showAll(_ isOn: Bool) {
    releaseField()
    visit.showAll(isOn)
  }
  func show(_ arrangement: Arrangement) {
    releaseField()
    board.show(arrangement)
  }
  /// A press on an icon at the left.
  func toggle(_ list: Arrangement) {
    releaseField()
    board.toggle(list)
  }
  func goBack() {
    releaseField()
    board.goBack()
  }
  func escape() {
    if enlarged != nil {
      shrink()
    } else if board.big != nil {
      makeSmall()
    } else if isPicking {
      isPicking = false
    } else if isWriting {
      stopWriting()
    } else if isChoosing {
      isChoosing = false
    } else if board.arrangement.isHome {
      close()
    } else {
      goBack()
    }
  }
  func choose() {
    releaseField()
    isChoosing.toggle()
  }
  /// Opens the message bar. A new reply is what you came for, so it is shown too.
  func write() {
    guard !isWriting else { return }
    releaseField()
    isChoosing = false
    tips.hide()
    isWriting = true
    showsMessages = board.desk.hasNewReply
  }
  /// What you wrote stays for the next time.
  func stopWriting() {
    guard isWriting else { return }
    releaseField()
    isWriting = false
    showsMessages = false
    isPicking = false
  }
  /// Shows a card that came with a message.
  func find(_ card: String) {
    stopWriting()
    stopGoingBack()
    board.find(card)
    found = board.arrangement == .stack ? nil : card
  }
  func sendMessage() {
    guard board.desk.canSendMessage else { return }
    Task { await board.desk.sendMessage() }
    showsMessages = true
  }
  /// Makes a card nearly as large as the window.
  func grow(_ card: String) {
    releaseField()
    tips.hide()
    board.grow(card)
    // Other buttons lie under the pointer now.
    moves.rearranged(at: .now)
  }
  func makeSmall() {
    guard board.big != nil else { return }
    releaseField()
    board.shrink()
    moves.rearranged(at: .now)
  }
  /// The big card's answer gets a new view there, so the cursor would be lost anyway.
  func moveAnswer() {
    releaseField()
    board.moveAnswer()
  }
  func hideOptions(_ card: String) {
    releaseField()  // it may be the one of "Other"
    board.hideOptions(card)
  }
  /// A click on the upper part of a card.
  func clickHeading(of card: String, inList: Bool) {
    let isBig = board.big?.id == card
    let count = NSEvent.clicks ?? 1
    switch headings.click(card, count: count, isBig: isBig, inList: inList) {
    case .foldSoon:
      folding[card]?.cancel()
      folding[card] = Task { [weak self] in
        try? await Task.sleep(for: HeadingClicks.wait)
        guard !Task.isCancelled, let self else { return }
        folding[card] = nil
        if board.isUnfolded(id: card) { board.fold(card) }
      }
    case .grow:
      folding.removeValue(forKey: card)?.cancel()
      grow(card)
      ignoreMoreClicks()
    case .shrink:
      makeSmall()
      ignoreMoreClicks()
    case nil: break
    }
  }
  /// A click on a folded card opens it; the second of a double-click makes it big.
  func clickFolded(_ card: String) {
    guard let count = NSEvent.clicks else { return board.fold(card) }  // VoiceOver
    let act = headings.click(card, count: count, isBig: false, inList: false)
    if count < 2 {
      board.fold(card)
    } else if act == .grow {
      grow(card)
      ignoreMoreClicks()
    }
  }
  func flip(next: Bool) {
    guard board.canTurn else { return }  // You go on writing on the only card.
    releaseField()
    board.flip(next: next)
  }
  func bring(_ card: String) {
    guard board.slots.dropFirst().contains(where: { $0.item.id == card }) else { return }
    releaseField()
    board.bring(card)
  }

  // MARK: what the icons and the line show

  /// Asks for the cards again. Without a hub nobody would answer, so no wave.
  func reload() {
    visit.reload()
    if hub == .live { waves += 1 }
  }

  /// The number on the icon of this list.
  func count(in list: Arrangement) -> Int {
    let desk = board.desk
    let (cards, status) = list == .working ? (desk.working, .needsAgent) : (desk.resolved, Item.Status.resolved)
    return cards.count { desk.shows($0) && sent[$0.id, default: status] == status }
  }

  func sends(_ item: Item) { sent[item.id] = item.status }

  /// It is on its way to an icon, which counts it when it lands.
  func flies(_ id: String, to icon: Spot, in seconds: Double) {
    flights[id] = Task { [weak self] in
      try? await Task.sleep(for: .seconds(seconds))
      guard !Task.isCancelled, let self else { return }
      arrived(id)
      if icon == .working { turns += 1 } else if icon == .resolved { ticks += 1 }
    }
  }

  /// It is where the hub says, or it was not sent after all.
  func arrived(_ id: String) {
    flights.removeValue(forKey: id)?.cancel()
    sent[id] = nil
  }

  /// The pictures that flew are gone.
  func landAll() {
    flights.values.forEach { $0.cancel() }
    flights = [:]
    if !sent.isEmpty { sent = [:] }
  }
}

extension View {
  /// Keeps `WindowParts.places` up to date. `isCurrent`: false for a view that is
  /// on its way out, which would still say where it is put aside.
  func spot(
    _ spot: WindowParts.Spot, in window: WindowParts,
    isCurrent: @escaping () -> Bool = { true }
  ) -> some View {
    modifier(SpotKeeper(spot: spot, window: window, isCurrent: isCurrent))
  }
}

private struct SpotKeeper: ViewModifier {
  let spot: WindowParts.Spot
  let window: WindowParts
  let isCurrent: () -> Bool
  @Environment(\.isPicture) private var isPicture

  func body(content: Content) -> some View {
    content.onGeometryChange(for: CGRect.self) {
      $0.frame(in: .global)
    } action: {
      // What lies somewhere in a picture is not in the window.
      if !isPicture, isCurrent() { window.places[spot] = $0 }
    }
  }
}
