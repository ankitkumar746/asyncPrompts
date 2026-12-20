import AppKit

/// Work in small steps, each at the start of a frame of its own, so that none
/// makes the screen wait. Ends with the last step.
final class FrameSteps: NSObject {
  private var link: CADisplayLink?
  private var steps: ArraySlice<() -> Void>

  init(on view: NSView, _ steps: [() -> Void]) {
    self.steps = steps[...]
    super.init()
    link = view.displayLink(target: self, selector: #selector(tick))
    link?.add(to: .main, forMode: .common)
  }

  func cancel() {
    link?.invalidate()
    link = nil
    steps = []
  }

  @objc private func tick() {
    let step = steps.popFirst()
    if steps.isEmpty { cancel() }
    step?()
  }
}
