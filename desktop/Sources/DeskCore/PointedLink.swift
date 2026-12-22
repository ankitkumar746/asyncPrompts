import CoreGraphics

/// Which link of a text a click may open: only the one that the box beside it names.
/// The text can change under a pointer that stays still, and a link with it.
public struct PointedLink {
  /// Where a link was drawn; a wrapped one has an area on each line.
  public struct Area: Equatable, Sendable {
    public let link: LinkAddress
    public let rect: CGRect
    public init(link: LinkAddress, rect: CGRect) {
      self.link = link
      self.rect = rect
    }
  }

  public private(set) var areas: [Area] = []
  private var box: Area?
  private var pressed: LinkAddress?

  public init() {}

  /// What the box names: what was pointed at, as long as it is still there.
  public static func box(for pointed: Area?, in areas: [Area]) -> Area? {
    areas.first { $0 == pointed }
  }

  /// The text was drawn with these links, and with this box.
  public mutating func draw(_ areas: [Area], box: Area?) {
    self.areas = areas
    self.box = Self.box(for: box, in: areas)
  }

  public func area(at point: CGPoint) -> Area? { areas.first { $0.rect.contains(point) } }

  /// The link a click at `point` would come to. `isOnTop` searches the whole window, and
  /// every text asks at each step of scrolling: so only for a point on a link.
  public func area(at point: CGPoint, isOnTop: () -> Bool) -> Area? {
    guard let area = area(at: point), isOnTop() else { return nil }
    return area
  }

  public mutating func press(at point: CGPoint) {
    pressed = box.flatMap { area(at: point) == $0 ? $0.link : nil }
  }

  /// The link to open, if this ends a click on one.
  public mutating func release(at point: CGPoint) -> LinkAddress? {
    defer { pressed = nil }
    guard let pressed, box?.link == pressed, area(at: point)?.link == pressed else { return nil }
    return pressed
  }
}
