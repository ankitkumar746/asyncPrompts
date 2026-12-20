import AppKit

/// Work in small steps, each at the start of a frame, so that none makes the
/// screen wait. Ends with the last step.
final class FrameSteps: NSObject {
  private var link: CADisplayLink?
  private var quick: ArraySlice<() -> Void>
  private var steps: ArraySlice<() -> Void>
  /// In seconds. After less than that, a frame has time for one more.
  private static let little = 0.003

  /// `quick`: what comes first, and may share a frame when it took little time.
  /// The `steps` after that have a frame each, as their work only begins when
  /// they have ended.
  init(on view: NSView, quick: [() -> Void], then steps: [() -> Void]) {
    self.quick = quick[...]
    self.steps = steps[...]
    super.init()
    link = view.displayLink(target: self, selector: #selector(tick))
    link?.add(to: .main, forMode: .common)
  }

  func cancel() {
    link?.invalidate()
    link = nil
    quick = []
    steps = []
  }

  @objc private func tick() {
    if !quick.isEmpty {
      let start = CACurrentMediaTime()
      while CACurrentMediaTime() - start < Self.little, let step = quick.popFirst() { step() }
      return
    }
    let step = steps.popFirst()
    if steps.isEmpty { cancel() }
    step?()
  }
}
