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
  /// Opens a link in a card's text. Made once, or every link in sight would be
  /// drawn again with each key.
  @ObservationIgnored let openLink: OpenURLAction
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
    openLink = OpenURLAction { link in
      board.openLink(link)
      return .handled
    }
  }
}
