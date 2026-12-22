import AppKit
import SwiftUI

/// Apple's glass, which sees the real desktop behind the window.
func appleGlass(radius: CGFloat, tint: CGFloat) -> NSGlassEffectView {
  let glass = NSGlassEffectView()
  glass.style = .clear
  glass.cornerRadius = radius
  glass.appearance = NSAppearance(named: .darkAqua)
  glass.tintColor = NSColor(red: 0.12, green: 0.13, blue: 0.19, alpha: tint)
  return glass
}

private struct AppleGlass: NSViewRepresentable {
  let radius: CGFloat

  func makeNSView(context: Context) -> NSGlassEffectView {
    appleGlass(radius: radius, tint: 0.35)
  }
  func updateNSView(_ glass: NSGlassEffectView, context: Context) {}
}

/// Behind the bar and the key row. A solid sheet with "Reduce transparency",
/// and in pictures, which can't see the desktop.
struct Glass: View {
  var radius: CGFloat = 16
  @Environment(\.isPicture) private var isPicture
  @Environment(\.accessibilityReduceTransparency) private var isSolid

  var body: some View {
    if isPicture || isSolid {
      RoundedRectangle(cornerRadius: radius).fill(Color(red: 0.2, green: 0.21, blue: 0.27))
        .strokeBorder(.white.opacity(0.3))
    } else {
      AppleGlass(radius: radius)
    }
  }
}

extension View {
  /// Keeps white words readable over a bright desktop.
  func shade() -> some View { shadow(color: .black.opacity(0.55), radius: 6, y: 1) }
}
