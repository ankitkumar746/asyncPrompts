import AppKit
import DeskCore
import IOSurface
import QuartzCore

/// Pictures of cards moving above the real ones. macOS plays them; the app does
/// no work per frame, and when they end nothing of them is left.
final class Motion: NSView {
  /// The stack as pictures, before or after it turned.
  struct Look {
    var slots: [Slot]
    /// The front card without its paper, as large as the card.
    var front: Snapshot?
    /// The lines of the cards behind, by the card's id.
    var lines: [String: Snapshot]

    var height: CGFloat { front?.size.height ?? 0 }
    fileprivate var surfaces: [IOSurface] {
      ([front].compactMap { $0 } + lines.values).map(\.surface)
    }
  }

  static let flipTime = 0.5
  static let suckTime = 0.55
  static let fadeTime = 0.15

  /// Counts from the top, like the cards do.
  let canvas = CALayer()
  private var glass: NSView?
  /// What to do when the flip that is playing ends.
  private var ended: (() -> Void)?
  /// Counts the flips, as one that was cut short still says that it ended.
  private var flips = 0
  private var sheets: [CALayer] = []
  /// What the pictures of the flip that is playing are drawn on.
  private var shown: Set<IOSurface> = []
  /// The same of the flip before. The next one draws on them again: macOS would
  /// take a second and more to give their memory back, and new ones would come
  /// on top. Until then it may use that memory for something else.
  private var spent: Set<IOSurface> = []
  /// How the stack looked when that flip ended.
  private var last: Look?
  private var endedAt: CFTimeInterval = 0
  /// So long that nothing of the last flip can be on screen any more.
  var isStill: Bool { sheets.isEmpty && CACurrentMediaTime() - endedAt > 0.1 }

  override init(frame: NSRect) {
    super.init(frame: frame)
    layer = CALayer()
    wantsLayer = true
    canvas.frame = CGRect(origin: .zero, size: frame.size)
    canvas.isGeometryFlipped = true
    canvas.zPosition = 1  // above the glass
    layer?.addSublayer(canvas)
  }
  required init?(coder: NSCoder) { nil }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  override func isAccessibilityElement() -> Bool { false }

  /// Ends everything at once.
  func end() {
    endFlip()
    canvas.sublayers = nil
    spent = []
    last = nil
  }

  // MARK: turning the stack

  /// Moves every card from where it lay to where it lies now. The front one is
  /// `arriving` like glass that turns into paper. `place`: where the front card
  /// lies, of which only the top counts.
  func flip(
    out: Look, in new: Look, at place: CGRect, arriving: Bool, then done: @escaping () -> Void
  ) {
    endFlip()
    ended = done
    flips += 1
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    CATransaction.setCompletionBlock { [weak self, flips] in
      MainActor.assumeIsolated { if self?.flips == flips { self?.endFlip() } }
    }
    shown = Set(out.surfaces + new.surfaces)
    last = new
    let before = Dictionary(uniqueKeysWithValues: out.slots.map { ($0.item.id, $0) })
    let after = Dictionary(uniqueKeysWithValues: new.slots.map { ($0.item.id, $0) })
    // The one that came forward is drawn last.
    let leaving = out.slots.filter { after[$0.item.id] == nil }
    for slot in leaving + new.slots.reversed() {
      let id = slot.item.id
      let sheet = Sheet(
        from: before[id].map { Sheet.Pose($0, frontHeight: out.height) },
        to: after[id].map { Sheet.Pose($0, frontHeight: new.height) },
        card: slot == new.slots.first ? new.front : before[id]?.role == .front ? out.front : nil,
        line: new.lines[id] ?? out.lines[id], width: place.width,
        arriving: arriving && slot == new.slots.first)
      sheet.layer.position = CGPoint(x: place.midX, y: place.minY)
      canvas.addSublayer(sheet.layer)
      sheets.append(sheet.layer)
    }
    if arriving, let front = new.slots.first, let from = before[front.item.id] {
      addGlass(under: place, height: new.height, from: from)
    }
    CATransaction.commit()
  }

  /// The card in front is shown as it is now.
  func endFlip() {
    flips += 1
    for sheet in sheets { sheet.removeFromSuperlayer() }
    sheets = []
    if !shown.isEmpty {
      spent = shown
      endedAt = CACurrentMediaTime()
    }
    shown = []
    for surface in spent { surface.setPurgeable(.purgeableVolatile, oldState: nil) }
    glass?.removeFromSuperview()
    glass = nil
    defer { ended = nil }
    ended?()
  }

  /// A surface of a picture that has played. Not before the next frame: until
  /// then it may be on screen.
  func spare(width: Int, height: Int) -> IOSurface? {
    guard
      let surface = spent.first(where: {
        $0.width == width && $0.height == height && !$0.isInUse
      })
    else { return nil }
    spent.remove(surface)
    return surface.setPurgeable([], oldState: nil) == KERN_SUCCESS ? surface : nil
  }

  /// The line of a card as the last flip showed it, if it is still the same and
  /// macOS has not taken its memory.
  func line(of item: Item, width: Int) -> Snapshot? {
    guard last?.slots.contains(where: { $0.item == item }) == true,
      let line = last?.lines[item.id], line.surface.width == width, spent.contains(line.surface)
    else { return nil }
    var state: IOSurfacePurgeabilityState = []
    guard line.surface.setPurgeable([], oldState: &state) == KERN_SUCCESS, state != .purgeableEmpty
    else { return nil }
    spent.remove(line.surface)
    return line
  }

  /// Behind the paper of the arriving card while that is thin.
  private func addGlass(under place: CGRect, height: CGFloat, from slot: Slot) {
    guard !NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency else { return }
    let frame = CGRect(
      x: place.minX, y: bounds.height - place.minY - height, width: place.width, height: height)
    let view = appleGlass(radius: 16, tint: 0.1)
    view.frame = frame
    addSubview(view)
    glass = view
    let (wide, tall) = (slot.scale, slot.scale * Sheet.behind / height)
    // About the layer's own corner, which is the lower left one.
    var start = CATransform3DMakeTranslation(
      place.width * (1 - wide) / 2, height * (1 - tall) - slot.y, 0)
    start = CATransform3DScale(start, wide, tall, 1)
    view.layer?.opacity = 0
    view.layer?.add(
      .move(
        "transform", from: NSValue(caTransform3D: start),
        to: NSValue(caTransform3D: CATransform3DIdentity)), forKey: nil)
    view.layer?.add(.clear("opacity", from: 1, to: 0), forKey: nil)
  }

  // MARK: sending

  /// The card is sucked into an icon like into a black hole: one whole picture
  /// of it, never cut. Its near side is pulled in first, so the card stretches,
  /// and the far side follows.
  func suck(_ card: Snapshot, from place: CGRect, to icon: CGPoint) {
    let sheet = CALayer()
    sheet.anchorPoint = .zero
    sheet.bounds = CGRect(origin: .zero, size: place.size)
    sheet.contents = card.surface
    sheet.allowsEdgeAntialiasing = true
    sheet.opacity = 0
    let move = CAKeyframeAnimation(keyPath: "transform")
    move.calculationMode = .discrete
    let steps = 33  // one position for each frame at 60 a second
    move.values = (0..<steps).map {
      let time = CGFloat($0) / CGFloat(steps - 1)
      return NSValue(caTransform3D: Self.stretched(place, to: icon, at: time))
    }
    let fade = CAKeyframeAnimation(keyPath: "opacity")
    fade.values = [1, 1, 0]
    fade.keyTimes = [0, 0.9, 1]
    play([move, fade], on: sheet, for: Self.suckTime)
  }

  private static func stretched(_ card: CGRect, to icon: CGPoint, at time: CGFloat)
    -> CATransform3D
  {
    func mix(_ a: CGFloat, _ b: CGFloat, _ part: CGFloat) -> CGFloat { a + (b - a) * part }
    /// Slow, then faster and faster.
    func pull(_ time: CGFloat) -> CGFloat {
      let time = max(0, min(1, time))
      return time * time * (2.2 - 1.2 * time)
    }
    let near = pull(time / 0.72)
    let far = pull((time - 0.1) / 0.9)
    let left = mix(card.minX, icon.x - 4, near)
    let right = mix(card.maxX, icon.x + 4, far)
    let rightHeight = mix(card.height, 8, far)
    // Never so thin that the picture smears.
    let leftHeight = max(rightHeight * 0.16, mix(card.height, 8, near))
    let leftTop = mix(card.midY, icon.y, near) - leftHeight / 2
    let rightTop = mix(card.midY, icon.y, far) - rightHeight / 2
    // Fits the whole rectangle between its left and its right side.
    let depth = leftHeight / rightHeight
    var fit = CATransform3DIdentity
    fit.m11 = (right * depth - left) / card.width
    fit.m12 = (rightTop * depth - leftTop) / card.width
    fit.m14 = (depth - 1) / card.width
    fit.m22 = leftHeight / card.height
    fit.m41 = left
    fit.m42 = leftTop
    return fit
  }

  /// A small card flies from an icon to the stack: Claude has answered.
  func chip(from icon: CGPoint, to place: CGPoint) {
    let chip = CALayer()
    chip.bounds = CGRect(x: 0, y: 0, width: 130, height: 32)
    chip.cornerRadius = 9
    chip.backgroundColor = Sheet.paper
    chip.position = place
    chip.opacity = 0
    let move = CABasicAnimation(keyPath: "position")
    move.fromValue = icon
    move.toValue = place
    let grow = CABasicAnimation(keyPath: "transform.scale")
    grow.fromValue = 0.15
    grow.toValue = 1
    let fade = CAKeyframeAnimation(keyPath: "opacity")
    fade.values = [0, 1, 0.9]
    play(
      [move, grow, fade], on: chip, for: Self.flipTime,
      pace: CAMediaTimingFunction(controlPoints: 0.3, 0.7, 0.2, 1))
  }

  /// With "Reduce motion": the card that was there fades, and nothing moves.
  func fade(_ card: Snapshot, at place: CGRect) {
    let sheet = CALayer()
    sheet.frame = place
    sheet.contents = card.surface
    sheet.opacity = 0
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = 1
    fade.toValue = 0
    play([fade], on: sheet, for: Self.fadeTime)
  }

  /// The layer is there as long as it moves.
  private func play(
    _ animations: [CAAnimation], on layer: CALayer, for time: Double,
    pace: CAMediaTimingFunction? = nil
  ) {
    let all = CAAnimationGroup()
    all.animations = animations
    all.duration = time
    all.timingFunction = pace
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    CATransaction.setCompletionBlock { MainActor.assumeIsolated { layer.removeFromSuperlayer() } }
    layer.zPosition = 1  // above a stack that turns
    canvas.addSublayer(layer)
    layer.add(all, forKey: "play")
    CATransaction.commit()
  }
}

extension CAAnimation {
  /// From one place in the stack to another.
  static func move(_ path: String, from: Any, to: Any) -> CAAnimation {
    basic(path, from, to, Motion.flipTime, CAMediaTimingFunction(controlPoints: 0.22, 0.8, 0.26, 1))
  }
  /// The arriving card turns from glass into paper.
  static func clear(_ path: String, from: Any, to: Any) -> CAAnimation {
    basic(path, from, to, 0.42, CAMediaTimingFunction(name: .easeOut))
  }
  private static func basic(
    _ path: String, _ from: Any, _ to: Any, _ time: Double, _ pace: CAMediaTimingFunction
  ) -> CAAnimation {
    let change = CABasicAnimation(keyPath: path)
    change.fromValue = from
    change.toValue = to
    change.duration = time
    change.timingFunction = pace
    return change
  }
}
