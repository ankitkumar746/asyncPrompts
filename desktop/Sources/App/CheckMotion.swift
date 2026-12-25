import AppKit
import DeskCore
import Synchronization

// For `CheckRun`: swipes of the app's own making, and what the motion costs.

/// Fingers moving on a trackpad, or a turn of a mouse wheel, at a point of the
/// window. Only the app's own window hears of it.
struct SwipeOrder: Decodable {
  var x: CGFloat
  var y: CGFloat
  /// Points for each step; more than 0 when the fingers move up, as without "natural" scrolling.
  var by: Int32
  /// The same to the side; less than 0 when they move left.
  var across: Int32
  var steps: Int
  /// Steps of the glide after the fingers are lifted.
  var glide: Int
  var wheel: Bool
  /// As from a real trackpad: the fingers first rest on it, and the events come one by one.
  var rests: Bool?

  func send(to panel: Panel?) -> Bool {
    guard let panel else { return false }
    // Step by step: as one expression it takes the compiler too long.
    var phases: [(phase: Int64, glide: Int64)] = []
    if wheel {
      phases = Array(repeating: (0, 0), count: steps)
    } else {
      if rests == true { phases.append((128, 0)) }
      for step in 0..<steps { phases.append((step == 0 ? 1 : 2, 0)) }
      phases.append((4, 0))
      for _ in 0..<glide { phases.append((0, 2)) }
    }
    var later = 0.0
    for (phase, glide) in phases {
      guard
        let turn = CGEvent(
          scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: phase & 132 == 0 ? by : 0,
          wheel2: phase & 132 == 0 ? across : 0, wheel3: 0)
      else { return false }
      turn.setIntegerValueField(.scrollWheelEventIsContinuous, value: wheel ? 0 : 1)
      turn.setIntegerValueField(.scrollWheelEventScrollPhase, value: phase)
      turn.setIntegerValueField(.scrollWheelEventMomentumPhase, value: glide)
      // Else all seem to come at once, and a wheel would never turn anew.
      turn.timestamp = clock_gettime_nsec_np(CLOCK_UPTIME_RAW)
      // Counted from the top of the main screen, as the window is there.
      turn.location = CGPoint(x: x, y: y)
      guard let event = NSEvent(cgEvent: turn) else { return false }
      if rests == true {
        later += 0.01
        DispatchQueue.main.asyncAfter(deadline: .now() + later) { panel.sendEvent(event) }
      } else {
        panel.sendEvent(event)
      }
    }
    return true
  }
}

/// Counts the frames of the window's screen, and the ones the app was late for.
final class FrameCount: NSObject {
  private var link: CADisplayLink?
  private var last: CFTimeInterval = 0
  private var gaps: [Double] = []
  /// In how many of them the pictures of cards were there.
  private var moving = 0
  private weak var panel: Panel?
  private let processor = CheckRun.processor
  private let work = CheckRun.work

  init?(in panel: Panel?) {
    self.panel = panel
    super.init()
    guard let view = panel?.contentView else { return nil }
    link = view.displayLink(target: self, selector: #selector(tick))
    link?.add(to: .main, forMode: .common)
  }

  @objc private func tick(_ link: CADisplayLink) {
    let now = CACurrentMediaTime()
    if last > 0 { gaps.append((now - last) * 1000) }
    last = now
    if panel?.motion?.canvas.sublayers?.isEmpty == false { moving += 1 }
  }

  /// As JSON. Late is more than one and a half frames at 60 a second.
  func end() -> String {
    link?.invalidate()
    let late = gaps.filter { $0 > 25 }
    let form = #"{"frames":%d,"moving":%d,"late":%d,"worst":%.0f,"processor":%.3f,"work":%.0f}"#
    return String(
      format: form, gaps.count, moving, late.count, gaps.max() ?? 0,
      CheckRun.processor - processor, CheckRun.work - work)
  }
}

/// The most memory the app takes until `end`. Looks every half a millisecond from
/// beside the main thread, which is busy just when it takes the most.
nonisolated final class MemoryWatch: Sendable {
  private let most = Mutex(0.0)
  private let isOver = Mutex(false)

  init() {
    let watch = Thread { [self] in
      while !isOver.withLock({ $0 }) {
        let now = CheckRun.memory
        most.withLock { $0 = max($0, now) }
        usleep(500)
      }
    }
    watch.qualityOfService = .userInteractive
    watch.start()
  }

  func end() -> Double {
    isOver.withLock { $0 = true }
    return most.withLock { $0 }
  }
}

/// Watches the real cards, frame by frame: how often something moved, and how
/// long something faded. The pictures of `Motion` don't count.
final class MoveWatch: NSObject {
  private let root: CALayer
  private var link: CADisplayLink?
  private var places: [CGPoint] = []
  private var clarity: [Float] = []
  private var moved = 0
  private var faded: [CFTimeInterval] = []

  init?(in panel: Panel?) {
    guard let cards = panel?.contentView?.subviews.last(where: { !($0 is Motion || $0 is PointerView) }),
      let layer = cards.layer
    else { return nil }
    root = layer
    super.init()
    (places, clarity) = look()
    link = cards.displayLink(target: self, selector: #selector(tick))
    link?.add(to: .main, forMode: .common)
  }

  private func look() -> ([CGPoint], [Float]) {
    var found: ([CGPoint], [Float]) = ([], [])
    func visit(_ layer: CALayer) {
      let now = layer.presentation() ?? layer
      let place = now.convert(CGPoint.zero, to: root.presentation() ?? root)
      found.0.append(CGPoint(x: place.x.rounded(), y: place.y.rounded()))
      found.1.append(now.opacity)
      layer.sublayers?.forEach(visit)
    }
    visit(root)
    return found
  }

  @objc private func tick(_ link: CADisplayLink) {
    let (places, clarity) = look()
    if places != self.places { moved += 1 }
    if clarity != self.clarity { faded.append(CACurrentMediaTime()) }
    (self.places, self.clarity) = (places, clarity)
  }

  /// As JSON: the frames in which something moved, and the seconds of fading.
  func end() -> String {
    link?.invalidate()
    let time = (faded.last ?? 0) - (faded.first ?? 0)
    return String(format: #"{"moved":%d,"faded":%.3f}"#, moved, time)
  }
}

extension Panel {
  var motion: Motion? { contentView?.subviews.lazy.compactMap { $0 as? Motion }.first }
}

extension Motion {
  /// Where a card that flies now began, from the top of the window.
  var flightTop: Double? {
    let all = canvas.sublayers?.compactMap { $0.animation(forKey: "play") as? CAAnimationGroup }
    let fit = all?.lazy.compactMap { $0.animations?.first as? CAKeyframeAnimation }.first
    return (fit?.values?.first as? NSValue).map { Double($0.caTransform3DValue.m42) }
  }
  var flightHeight: Double? {
    let sheet = canvas.sublayers?.first {
      let all = $0.animation(forKey: "play") as? CAAnimationGroup
      return all?.animations?.first is CAKeyframeAnimation
    }
    return sheet.map { Double($0.bounds.height) }
  }
}
