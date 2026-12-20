import AppKit
import DeskCore

// For `CheckRun`: swipes of the app's own making, and what the motion costs.

/// Fingers moving on a trackpad, or a turn of a mouse wheel, at a point of the
/// window. Only the app's own window hears of it.
struct SwipeOrder: Decodable {
  var x: CGFloat
  var y: CGFloat
  /// Points for each step; less than 0 when the fingers move up.
  var by: Int32
  var steps: Int
  /// Steps of the glide after the fingers are lifted.
  var glide: Int
  var wheel: Bool

  func send(to panel: Panel?) -> Bool {
    guard let panel else { return false }
    let phases: [(phase: Int64, glide: Int64)] =
      wheel
      ? Array(repeating: (0, 0), count: steps)
      : (0..<steps).map { ($0 == 0 ? 1 : 2, 0) } + [(4, 0)]
        + Array(repeating: (0, 2), count: glide)
    for (phase, glide) in phases {
      guard
        let turn = CGEvent(
          scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: phase == 4 ? 0 : by,
          wheel2: 0, wheel3: 0)
      else { return false }
      turn.setIntegerValueField(.scrollWheelEventIsContinuous, value: wheel ? 0 : 1)
      turn.setIntegerValueField(.scrollWheelEventScrollPhase, value: phase)
      turn.setIntegerValueField(.scrollWheelEventMomentumPhase, value: glide)
      // Else all seem to come at once, and a wheel would never turn anew.
      turn.timestamp = clock_gettime_nsec_np(CLOCK_UPTIME_RAW)
      // Counted from the top of the main screen, as the window is there.
      turn.location = CGPoint(x: x, y: y)
      guard let event = NSEvent(cgEvent: turn) else { return false }
      panel.sendEvent(event)
    }
    return true
  }
}

/// Counts the frames of the window's screen, and the ones the app was late for.
final class FrameCount: NSObject {
  private var link: CADisplayLink?
  private var last: CFTimeInterval = 0
  private var gaps: [Double] = []
  private let processor = CheckRun.processor

  init?(in panel: Panel?) {
    super.init()
    guard let view = panel?.contentView else { return nil }
    link = view.displayLink(target: self, selector: #selector(tick))
    link?.add(to: .main, forMode: .common)
  }

  @objc private func tick(_ link: CADisplayLink) {
    let now = CACurrentMediaTime()
    if last > 0 { gaps.append((now - last) * 1000) }
    last = now
  }

  /// As JSON. Late is more than one and a half frames at 60 a second.
  func end() -> String {
    link?.invalidate()
    let late = gaps.filter { $0 > 25 }
    return String(
      format: #"{"frames":%d,"late":%d,"worst":%.0f,"processor":%.3f}"#, gaps.count, late.count,
      gaps.max() ?? 0, CheckRun.processor - processor)
  }
}

extension Panel {
  var motion: Motion? { contentView?.subviews.lazy.compactMap { $0 as? Motion }.first }
}
