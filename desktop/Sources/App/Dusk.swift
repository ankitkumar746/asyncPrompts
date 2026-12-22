import DeskCore
import SwiftUI

/// Cards end in the dark, not in the desktop: a dark sheet lies behind their
/// last stretch, so nothing behind the window shows through the fading paper.
/// It is as tall as the cards reach, so an empty place gets no dark block.
struct Dusk: View {
  let reach: CGFloat

  /// At the line, and under the bar.
  static let height: CGFloat = 140
  static let top: CGFloat = 64

  private static let ink = Color(red: 0.07, green: 0.075, blue: 0.1)
  /// What stays of the paper: whole until the sheet behind it is solid, and
  /// gone before the sheet ends.
  static let paper = LinearGradient(
    stops: [
      .init(color: .black, location: 0.2), .init(color: .black.opacity(0.72), location: 0.42),
      .init(color: .black.opacity(0.28), location: 0.66), .init(color: .clear, location: 0.86),
    ], startPoint: .top, endPoint: .bottom)
  static let sheet = LinearGradient(
    stops: [
      .init(color: ink.opacity(0), location: 0), .init(color: ink, location: 0.2),
      .init(color: ink, location: 0.9), .init(color: ink.opacity(0), location: 1),
    ], startPoint: .top, endPoint: .bottom)

  var body: some View {
    let corner: CGFloat = reach < Self.height ? 16 : 0
    Self.sheet.frame(height: Self.height)
      .mask(alignment: .top) {
        UnevenRoundedRectangle(bottomLeadingRadius: corner, bottomTrailingRadius: corner)
          .frame(height: reach)
      }
      .allowsHitTesting(false).accessibilityHidden(true)
  }
}

/// The list, fading out at the line and, once scrolled, under the bar.
struct FadedList: View {
  let desk: Desk
  let width: CGFloat
  @Environment(WindowParts.self) private var window

  var body: some View {
    ListView(desk: desk, width: width)
      .mask {
        VStack(spacing: 0) {
          ZStack {
            Color.black.opacity(1 - window.under)
            Dusk.paper.scaleEffect(y: -1)
          }
          .frame(height: Dusk.top)
          Color.black
          Dusk.paper.frame(height: Dusk.height)
        }
      }
      .background(alignment: .top) {
        Dusk.sheet.scaleEffect(y: -1).frame(width: width, height: Dusk.top)
          .opacity(window.under).allowsHitTesting(false).accessibilityHidden(true)
      }
      .background(alignment: .bottom) { Dusk(reach: window.reach).frame(width: width) }
  }
}

/// A thin, still line of light just above the Dock. Cards fade out into it.
struct FloorLine: View {
  let width: CGFloat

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
    }
    .frame(width: width, height: 2).allowsHitTesting(false).accessibilityHidden(true)
  }
}
