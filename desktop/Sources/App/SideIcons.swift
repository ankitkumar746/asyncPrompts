import SwiftUI

/// Where sent cards go. Plain pictures for now; icons that count, turn and open
/// what is in them will take these places.
struct SideIcons: View {
  @Environment(WindowParts.self) private var window

  var body: some View {
    VStack(spacing: 12) {
      icon("hourglass").spot(.working, in: window)
      icon("checkmark").spot(.resolved, in: window)
    }
    .accessibilityHidden(true)
  }

  private func icon(_ name: String) -> some View {
    Image(systemName: name).font(.system(size: 21, weight: .semibold)).foregroundStyle(.white)
      .frame(width: 58, height: 56).background(Glass(radius: 17).padding(.leading, -30))
  }
}
