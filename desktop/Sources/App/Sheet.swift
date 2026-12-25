import AppKit
import DeskCore
import QuartzCore

/// One card of the stack on its way from one slot to another: its paper, and on
/// it a picture of the card, or of the line it shows when it lies behind.
struct Sheet {
  /// How a card lies, as `StackView` draws it.
  struct Pose {
    var y: CGFloat
    var scale: CGFloat
    var height: CGFloat
    var role: Slot.Role

    init(_ slot: Slot, frontHeight: CGFloat) {
      y = slot.y
      scale = slot.scale
      role = slot.role
      height = slot.role == .front ? frontHeight : Sheet.behind
    }

    var isFront: Bool { role == .front }
    var corner: CGFloat { isFront ? 16 : 12 }
    var transform: NSValue {
      let moved = CATransform3DMakeTranslation(0, y, 0)
      return NSValue(caTransform3D: CATransform3DScale(moved, scale, scale, 1))
    }
    var color: CGColor { role == .edge ? Sheet.sunken : Sheet.paper }
    var shadow: (opacity: Float, radius: CGFloat, offset: CGSize) {
      isFront ? (0.4, 24, CGSize(width: 0, height: 14)) : (0.16, 4, .zero)
    }
  }

  /// How tall a card behind is; the front one covers its lower part.
  static let behind: CGFloat = 150
  static var paper: CGColor { Type.now(Type.paper) }
  static var sunken: CGColor { Type.now(Type.sunken) }

  let layer = CALayer()
  private let sheet = CALayer()
  /// Keeps the pictures inside the paper.
  private let words = CALayer()

  /// Without `from` the card appears where it goes, without `to` it fades where it lies.
  init(
    from: Pose?, to: Pose?, card: Snapshot?, line: Snapshot?, width: CGFloat, arriving: Bool
  ) {
    guard let start = from ?? to, let end = to ?? from else { return }
    layer.anchorPoint = CGPoint(x: 0.5, y: 0)
    layer.bounds = CGRect(x: 0, y: 0, width: width, height: 0)
    change("transform", on: layer, from: start.transform, to: end.transform)
    if from == nil { appear(layer) }
    if to == nil { change("opacity", on: layer, from: 1, to: 0) }

    let paper = CALayer()
    for part in [sheet, words] {
      part.anchorPoint = .zero
      layer.addSublayer(part)
    }
    sheet.addSublayer(paper)
    draw(paper, from: start, to: end, width: width)
    words.masksToBounds = true
    change("bounds", on: words, from: rect(start, width), to: rect(end, width))
    change("cornerRadius", on: words, from: start.corner, to: end.corner)
    if arriving { sheet.add(.clear("opacity", from: 0.3, to: 1), forKey: nil) }

    add(line, from: start.role == .line, to: end.role == .line)
    if let picture = add(card, from: start.isFront, to: end.isFront), arriving {
      // Both at once: it appears, and turns from glass into paper.
      let clear = CALayer()
      clear.frame = picture.frame
      picture.removeFromSuperlayer()
      clear.addSublayer(picture)
      clear.add(.clear("opacity", from: 0.25, to: 1), forKey: nil)
      words.addSublayer(clear)
    }
  }

  private func rect(_ pose: Pose, _ width: CGFloat) -> CGRect {
    CGRect(x: 0, y: 0, width: width, height: pose.height)
  }

  private func draw(_ paper: CALayer, from start: Pose, to end: Pose, width: CGFloat) {
    func shape(_ pose: Pose) -> CGPath {
      CGPath(
        roundedRect: rect(pose, width), cornerWidth: pose.corner, cornerHeight: pose.corner,
        transform: nil)
    }
    paper.anchorPoint = .zero
    paper.shadowColor = .black
    if Type.isDark {
      paper.borderWidth = 1
      paper.borderColor = Type.now(Type.edge)
    }
    change("bounds", on: paper, from: rect(start, width), to: rect(end, width))
    change("cornerRadius", on: paper, from: start.corner, to: end.corner)
    change("backgroundColor", on: paper, from: start.color, to: end.color)
    change("shadowPath", on: paper, from: shape(start), to: shape(end))
    change("shadowOpacity", on: paper, from: start.shadow.opacity, to: end.shadow.opacity)
    change("shadowRadius", on: paper, from: start.shadow.radius, to: end.shadow.radius)
    change("shadowOffset", on: paper, from: start.shadow.offset, to: end.shadow.offset)
  }

  /// Shows a picture before, after, or both.
  @discardableResult private func add(
    _ picture: Snapshot?, from start: Bool, to end: Bool
  ) -> CALayer? {
    guard let picture, start || end else { return nil }
    let layer = CALayer()
    layer.frame = CGRect(origin: .zero, size: picture.size)
    layer.contents = picture.surface
    words.addSublayer(layer)
    if !start { appear(layer) }
    if !end { change("opacity", on: layer, from: 1, to: 0) }
    return layer
  }

  private func appear(_ layer: CALayer) { change("opacity", on: layer, from: 0, to: 1) }

  private func change(_ path: String, on layer: CALayer, from: Any, to: Any) {
    layer.setValue(to, forKeyPath: path)
    layer.add(.move(path, from: from, to: to), forKey: path)
  }
}
