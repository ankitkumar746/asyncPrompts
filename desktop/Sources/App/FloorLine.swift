import AppKit
import SwiftUI

/// A thin line of light just above the Dock. Cards fade out into it. It is
/// still, except for one wave when the cards are asked for again.
struct FloorLine: View {
  let width: CGFloat
  @Environment(WindowParts.self) private var window
  @Environment(\.isPicture) private var isPicture

  var body: some View {
    ZStack {
      Ellipse().fill(
        RadialGradient(
          colors: [.white.opacity(0.22), .clear], center: .center, startRadius: 0,
          endRadius: width / 2)
      ).frame(height: 13)
      LinearGradient(
        colors: [.clear, .white.opacity(0.75), .clear], startPoint: .leading, endPoint: .trailing
      ).frame(height: 1)
      if !isPicture { Wave(count: window.waves, isCalm: window.isCalm()) }
    }
    .frame(width: width, height: 2).allowsHitTesting(false).accessibilityHidden(true)
  }
}

/// A spark that runs along the line once each time `count` changes. macOS moves
/// it; the app does nothing meanwhile.
private struct Wave: NSViewRepresentable {
  let count: Int
  /// With "Reduce motion" it lights up in the middle and moves nowhere.
  let isCalm: Bool

  final class Line: NSView {
    private let spark = CAGradientLayer()
    var count: Int

    init(_ count: Int) {
      self.count = count
      super.init(frame: .zero)
      wantsLayer = true
      spark.colors = [0, 1, 0].map { NSColor(white: 1, alpha: $0).cgColor }
      spark.startPoint = CGPoint(x: 0, y: 0.5)
      spark.endPoint = CGPoint(x: 1, y: 0.5)
      spark.frame = CGRect(x: 0, y: 0, width: 190, height: 2)
      spark.opacity = 0
      layer?.addSublayer(spark)
    }
    required init?(coder: NSCoder) { nil }

    func run(isCalm: Bool) {
      let light = CAKeyframeAnimation(keyPath: "opacity")
      light.values = [0, 1, 1, 0]
      let move = CABasicAnimation(keyPath: "position.x")
      move.fromValue = isCalm ? bounds.midX : 0
      move.toValue = isCalm ? bounds.midX : bounds.width
      let all = CAAnimationGroup()
      all.animations = [light, move]
      all.duration = 0.8
      all.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
      spark.add(all, forKey: "run")
    }
  }

  func makeNSView(context: Context) -> Line { Line(count) }
  func updateNSView(_ line: Line, context: Context) {
    guard count != line.count else { return }
    line.count = count
    line.run(isCalm: isCalm)
  }
}
