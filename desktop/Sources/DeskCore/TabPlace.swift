import CoreGraphics

/// Where you dragged the tab. Points count from the lower left, as macOS does.
public struct TabPlace: Equatable, Sendable {
  public enum Edge: String, CaseIterable, Sendable { case left, right, top, bottom }
  public var edge: Edge
  /// How far along the edge, from the top or from the left: 0 to 1.
  public var part: CGFloat

  public init(edge: Edge, part: CGFloat) {
    self.edge = edge
    self.part = part
  }

  /// To keep for the next start.
  public var text: String { "\(edge.rawValue) \(Double(part))" }
  public init?(_ text: String) {
    let words = text.split(separator: " ")
    guard words.count == 2, let edge = Edge(rawValue: String(words[0])),
      let part = Double(words[1]), (0...1).contains(part)
    else { return nil }
    self.init(edge: edge, part: part)
  }

  /// `room`: the screen without the menu bar and the Dock. Without a place: at the
  /// right, a little under the menu bar.
  public static func frame(_ place: TabPlace?, _ size: CGSize, in room: CGRect) -> CGRect {
    guard let place else {
      let corner = CGPoint(x: room.maxX - size.width, y: room.maxY - 36 - size.height)
      return CGRect(origin: corner, size: size)
    }
    let free = CGSize(width: room.width - size.width, height: room.height - size.height)
    let corner =
      switch place.edge {
      case .left: CGPoint(x: room.minX, y: room.minY + free.height * (1 - place.part))
      case .right: CGPoint(x: room.minX + free.width, y: room.minY + free.height * (1 - place.part))
      case .top: CGPoint(x: room.minX + free.width * place.part, y: room.minY + free.height)
      case .bottom: CGPoint(x: room.minX + free.width * place.part, y: room.minY)
      }
    return CGRect(origin: corner, size: size)
  }

  /// Another edge has to be this much nearer, else the tab would jump to and fro in
  /// a corner.
  private static let lead: CGFloat = 20

  /// `grabbed`: where in the tab you took hold of it, so that it stays under the pointer.
  public static func dragged(
    from place: TabPlace?, to pointer: CGPoint, grabbedAt grabbed: CGPoint, _ size: CGSize,
    in room: CGRect
  ) -> TabPlace {
    let now = place?.edge ?? .right
    func distance(to edge: Edge) -> CGFloat {
      let distance =
        switch edge {
        case .right: room.maxX - pointer.x
        case .left: pointer.x - room.minX
        case .top: room.maxY - pointer.y
        case .bottom: pointer.y - room.minY
        }
      return edge == now ? distance - lead : distance
    }
    let edge = Edge.allCases.min { distance(to: $0) < distance(to: $1) } ?? now
    let part: CGFloat
    switch edge {
    case .left, .right:
      part = 1 - (pointer.y - grabbed.y - room.minY) / max(1, room.height - size.height)
    case .top, .bottom:
      part = (pointer.x - grabbed.x - room.minX) / max(1, room.width - size.width)
    }
    return TabPlace(edge: edge, part: min(1, max(0, part)))
  }
}

/// A press on the tab: a click, or the start of moving it.
public struct TabPress: Equatable, Sendable {
  private let start: CGPoint
  public private(set) var isClick = true

  public init(at start: CGPoint) { self.start = start }

  /// True once it has moved further than a hand shakes.
  public mutating func moves(to point: CGPoint) -> Bool {
    if hypot(point.x - start.x, point.y - start.y) > 4 { isClick = false }
    return !isClick
  }
}
