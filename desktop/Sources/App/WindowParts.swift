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
  /// Not shown, so a change draws nothing again.
  @ObservationIgnored var moves = ListMoves()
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
}
