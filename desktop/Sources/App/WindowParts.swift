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
    /// What an info box explains, and the project's own box.
    case info(InfoSpot), projectBox
    /// The keys that work here, at the bottom.
    case keys
    /// A card in the list.
    case card(String)
  }
  /// From the window's upper left corner.
  @ObservationIgnored var places: [Spot: CGRect] = [:]
  /// The info boxes' own, by what they explain.
  var infoPlaces: [InfoSpot: CGRect] {
    var found: [InfoSpot: CGRect] = [:]
    for spot in InfoSpot.all { found[spot] = places[.info(spot)] }
    found[.working] = places[.working]
    found[.resolved] = places[.resolved]
    return found
  }
  @ObservationIgnored let tips = Tips()
  /// The list of projects is open.
  var isChoosing = false {
    didSet { if isChoosing { tips.hide() } }
  }
  /// How often the cards were asked for again; each time a wave runs.
  private(set) var waves = 0
  /// Sent cards on their way to an icon, and how many have landed there.
  private(set) var flying: [Spot: Int] = [:]
  private(set) var turns = 0
  private(set) var ticks = 0
  @ObservationIgnored private var flights: [Task<Void, Never>] = []
  /// The option picked last with a key, to bring into sight.
  var pickedByKey: String?
  /// Takes the cursor out of its field, which then hands over letters that are
  /// still being put together.
  @ObservationIgnored var releaseField: () -> Void = {}
  /// "Reduce motion" is on. The app's own check can change it.
  @ObservationIgnored var isCalm = {
    NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
  }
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
    if isChoosing {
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

  /// A card is on its way to an icon, which counts it when it lands.
  func flies(to icon: Spot, in seconds: Double) {
    flying[icon, default: 0] += 1
    flights.append(
      Task { [weak self] in
        try? await Task.sleep(for: .seconds(seconds))
        if !Task.isCancelled { self?.lands(on: icon) }
      })
  }

  private func lands(on icon: Spot) {
    flying[icon, default: 1] -= 1
    if icon == .working { turns += 1 } else { ticks += 1 }
    if flying.values.allSatisfy({ $0 == 0 }) { flights = [] }
  }

  /// The pictures that flew are gone.
  func landAll() {
    flights.forEach { $0.cancel() }
    flights = []
    if !flying.isEmpty { flying = [:] }
  }
}

extension View {
  /// Keeps `WindowParts.places` up to date.
  func spot(_ spot: WindowParts.Spot, in window: WindowParts) -> some View {
    modifier(SpotKeeper(spot: spot, window: window))
  }
}

private struct SpotKeeper: ViewModifier {
  let spot: WindowParts.Spot
  let window: WindowParts
  @Environment(\.isPicture) private var isPicture

  func body(content: Content) -> some View {
    content.onGeometryChange(for: CGRect.self) {
      $0.frame(in: .global)
    } action: {
      // What lies somewhere in a picture is not in the window.
      if !isPicture { window.places[spot] = $0 }
    }
  }
}
