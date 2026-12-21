import DeskCore
import SwiftUI

/// At the left edge: the cards Claude works on and the closed ones. Sent cards fly
/// here. A press lists what is in them, another one goes back.
struct DockIcons: View {
  let desk: Desk
  @Environment(WindowParts.self) private var window

  var body: some View {
    VStack(spacing: 12) {
      icon(.working, .working, desk.working) {
        Hourglass(turns: window.turns, isCalm: window.isCalm())
      }
      icon(.resolved, .resolved, desk.resolved) {
        Tick(count: window.ticks, isCalm: window.isCalm())
      }
    }
  }

  private func icon(
    _ list: Arrangement, _ spot: WindowParts.Spot, _ cards: [Item],
    @ViewBuilder picture: () -> some View
  ) -> some View {
    let isOn = window.board.arrangement == list
    // One that is still on its way counts when it lands.
    let count = max(0, cards.count(where: desk.shows) - window.flying[spot, default: 0])
    return Button {
      window.toggle(list)
    } label: {
      picture().frame(width: 30, height: 30).foregroundStyle(isOn ? Type.blue : .white)
        .frame(width: 58, height: 56)
        .background {
          if isOn {
            UnevenRoundedRectangle(bottomTrailingRadius: 17, topTrailingRadius: 17).fill(Type.paper)
          } else {
            Glass(radius: 17).padding(.leading, -30)
          }
        }
        .overlay(alignment: .topTrailing) {
          if count > 0 {
            Text(verbatim: "\(count)").font(Type.ui(11.5, 600)).foregroundStyle(Type.ink)
              .padding(.horizontal, 5).frame(minWidth: 20, minHeight: 20)
              .background(Type.paper, in: .capsule).offset(x: 5, y: -5)
          }
        }
        .contentShape(.rect)
    }
    .spot(spot, in: window)
    .accessibilityLabel(
      "\(list == .working ? "Claude is working" : "Resolved"): \(count) \(count == 1 ? "card" : "cards")"
    )
    .accessibilityAddTraits(isOn ? .isSelected : [])
  }
}

/// Turns over once for each card that lands; half a turn looks the same as none.
private struct Hourglass: View {
  let turns: Int
  let isCalm: Bool

  var body: some View {
    let glass = Image(systemName: "hourglass").font(.system(size: 21, weight: .semibold))
    if isCalm {
      glass
    } else {
      glass.keyframeAnimator(initialValue: 0.0, trigger: turns) { glass, angle in
        glass.rotationEffect(.degrees(angle))
      } keyframes: { _ in
        MoveKeyframe(0)
        CubicKeyframe(192, duration: 0.42)
        CubicKeyframe(180, duration: 0.16)
      }
    }
  }
}

/// Is drawn once more for each card that lands.
private struct Tick: View {
  let count: Int
  let isCalm: Bool

  private static let line = Path {
    $0.move(to: CGPoint(x: 6, y: 16))
    $0.addLine(to: CGPoint(x: 12, y: 22))
    $0.addLine(to: CGPoint(x: 24, y: 8.8))
  }
  private func drawn(_ part: Double) -> some View {
    Self.line.trimmedPath(from: 0, to: part)
      .stroke(style: StrokeStyle(lineWidth: 2.8, lineCap: .round, lineJoin: .round))
  }

  var body: some View {
    if isCalm {
      drawn(1)
    } else {
      KeyframeAnimator(initialValue: 1.0, trigger: count) {
        drawn($0)
      } keyframes: { _ in
        MoveKeyframe(0.0)
        CubicKeyframe(1.0, duration: 0.4)
      }
    }
  }
}
