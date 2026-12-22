import DeskCore
import SwiftUI

/// Everything in the window, over a softened desktop.
struct Overlay: View {
  let desk: Desk
  let size: CGSize
  /// Kept free at the bottom and at the left, for the Dock.
  let floor: CGFloat
  let left: CGFloat

  static let footHeight: CGFloat = 40
  static let footGap: CGFloat = 14

  @Environment(WindowParts.self) private var window

  private var width: CGFloat { min(820, (size.width - 2 * left) * 0.82) }

  var body: some View {
    let headline = Headline(desk, hub: window.hub, isLoaded: window.visit.isLoaded)
    ZStack(alignment: .top) {
      Color.black.opacity(0.001).onTapGesture { window.close() }.accessibilityHidden(true)
      VStack(spacing: 0) {
        Text(verbatim: headline.title).font(Type.serif(46, 500)).foregroundStyle(.white).shade()
          .lineLimit(1).minimumScaleFactor(0.5).accessibilityAddTraits(.isHeader)
        Group {
          if let note = headline.note { Text(verbatim: note) } else { OtherProjects(desk: desk) }
        }
        .font(Type.ui(14.5)).foregroundStyle(.white).shade().frame(height: 24).padding(.top, 4)
        Bar(desk: desk, width: width).padding(.top, 12)
        if let instead = headline.instead {
          Text(verbatim: instead).font(Type.serif(22)).foregroundStyle(.white).shade()
            .padding(.top, 60)
        }
        FadedList(desk: desk, width: width)
          .padding(.bottom, floor + Self.footHeight + Self.footGap)
      }
      .padding(.top, 48)
      VStack(spacing: Self.footGap) {
        Spacer()
        FloorLine(width: min(size.width * 0.8, width * 1.5))
        KeyRow()
      }
      .padding(.bottom, floor)
    }
    .frame(width: size.width, height: size.height)
    .environment(\.colorScheme, .light).buttonStyle(.plain)
    .linkTips { window.namedLink = $0 }
    // Only a card opens links, and only those it looked at first (`CardBody`).
    .environment(\.openURL, OpenURLAction { _ in .discarded })
    .accessibilityAction(.escape) { window.close() }
  }
}

/// Where else cards wait. A press shows that project; the bar lists them all.
private struct OtherProjects: View {
  let desk: Desk
  @Environment(WindowParts.self) private var window

  var body: some View {
    let others = desk.projects.filter { $0.key != desk.current && $0.needs > 0 }
    HStack(spacing: 12) {
      ForEach(others.prefix(3), id: \.key) { project in
        Button {
          window.visit.show(project.key)
        } label: {
          Text(verbatim: "\(project.needs) more in \(project.name)").underline().lineLimit(1)
        }
      }
      if others.count > 3 {
        Text(verbatim: "and \(others.dropFirst(3).reduce(0) { $0 + $1.needs }) elsewhere")
      }
    }
  }
}

/// The keys that work here, under the line.
private struct KeyRow: View {
  var body: some View {
    HStack(spacing: 8) {
      ForEach([("⌘ ↵", "send"), ("esc", "back to work")], id: \.0) { key, does in
        Text(verbatim: key).font(Type.mono(12)).foregroundStyle(Type.ink2)
          .padding(.horizontal, 6).padding(.vertical, 2)
          .background(Type.paper, in: .rect(cornerRadius: 5))
        Text(verbatim: does).padding(.trailing, 8)
      }
    }
    .font(Type.ui(14)).foregroundStyle(.white).padding(.leading, 12).padding(.trailing, 6)
    .frame(height: Overlay.footHeight).background(Glass(radius: 14))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Command Return sends the card you are on. Escape goes back to work.")
  }
}
