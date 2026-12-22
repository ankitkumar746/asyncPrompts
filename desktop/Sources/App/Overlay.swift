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
  /// Above the front card, for what shows of the cards behind it.
  private static let behind: CGFloat = 128

  @Environment(WindowParts.self) private var window

  private var width: CGFloat { min(820, (size.width - 2 * left) * 0.82) }

  var body: some View {
    let isStack = window.board.arrangement == .stack
    let headline = Headline(
      desk, hub: window.hub, isLoaded: window.visit.isLoaded,
      in: window.board.arrangement, isEmpty: window.board.isEmpty)
    ZStack(alignment: .top) {
      Color.black.opacity(0.001).onTapGesture {
        // The first click of a double-click may have sent a taller card that lay here.
        if (NSEvent.clicks ?? 1) < 2 { window.close() }
      }
      .accessibilityHidden(true)
      VStack(spacing: 0) {
        Text(verbatim: headline.title).font(Type.serif(46, 500)).foregroundStyle(.white).shade()
          .lineLimit(1).minimumScaleFactor(0.5).accessibilityAddTraits(.isHeader)
        ZStack {  // keeps its height when it is empty
          if let note = headline.note {
            HStack(spacing: 12) {
              Words(text: note, opensPage: headline.pointsToPage && headline.instead == nil)
              if headline.pointsToPage, window.board.arrangement.isHome { OtherProjects(desk: desk) }
            }
          } else if window.board.arrangement.isHome {
            OtherProjects(desk: desk)
          }
        }
        .font(Type.ui(14.5)).foregroundStyle(.white).shade().frame(height: 24).padding(.top, 4)
        Bar(desk: desk, width: width).padding(.top, 12)
        if let instead = headline.instead {
          Words(text: instead, opensPage: headline.pointsToPage)
            .font(Type.serif(22)).foregroundStyle(.white).shade()
            .padding(.top, 60)
        }
        Group {
          if isStack {
            StackView(desk: desk, width: width).padding(.top, Self.behind)
          } else {
            FadedList(desk: desk, width: width)
          }
        }
        .padding(.bottom, floor + Self.footHeight + Self.footGap)
      }
      .padding(.top, 48).read(first: 3)
      VStack(spacing: Self.footGap) {
        Spacer()
        FloorLine(width: min(size.width * 0.8, width * 1.5))
        KeyRow().spot(.keys, in: window).opacity(window.enlarged == nil ? 1 : 0)
      }
      .padding(.bottom, floor).read(first: 1)
      HStack {
        DockIcons().padding(.leading, left)
        Spacer()
      }
      .frame(maxHeight: .infinity).read(first: 2)
      TipLayer(desk: desk)
      if window.isChoosing { ProjectMenu(desk: desk, size: size, floor: floor) }
      if let enlarged = window.enlarged {
        BigPicture(enlarged: enlarged)
        KeyRow(enlarged: enlarged).opacity(enlarged.isOut && enlarged.saysKeys ? 1 : 0)
          .frame(maxHeight: .infinity, alignment: .bottom).padding(.bottom, floor)
          .allowsHitTesting(false)
      }
    }
    .frame(width: size.width, height: size.height)
    .environment(\.colorScheme, .light).environment(\.windowSize, size).buttonStyle(.plain)
    .linkTips { window.namedLink = $0 }
    // Only a card opens links, and only those it looked at first (`CardBody`).
    .environment(\.openURL, OpenURLAction { _ in .discarded })
    .accessibilityAction(.escape) { window.escape() }
  }
}

extension View {
  /// VoiceOver reads what is in it together, and the highest number first; else it
  /// would go by the place on screen, and read the icons in the middle of a card.
  fileprivate func read(first priority: Double) -> some View {
    accessibilityElement(children: .contain).accessibilitySortPriority(priority)
  }
}

/// A line of the headline; a button when the web page has more.
private struct Words: View {
  let text: String
  let opensPage: Bool
  @Environment(WindowParts.self) private var window

  var body: some View {
    if opensPage {
      Button {
        Task { await window.board.openWebPage(from: Board.headline) }
      } label: {
        Text(verbatim: window.board.webTrouble[Board.headline] ?? text).underline().lineLimit(1)
      }
      .accessibilityHint("Opens the web page")
    } else {
      Text(verbatim: text)
    }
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
          window.show(project.key)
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
  /// The picture they are for, instead of the cards.
  var enlarged: Enlarged?
  @Environment(WindowParts.self) private var window

  private var isStack: Bool { window.board.arrangement == .stack }
  private var back: String {
    if window.board.arrangement.isHome { return "back to work" }
    return window.board.home == .stack ? "back to the stack" : "back to all cards"
  }
  private var keys: [(key: String, does: String)] {
    if enlarged != nil {
      return [
        ("swipe up", "zoom in"), ("swipe down", "zoom out"), ("drag", "move"),
        ("double-click", "back to the card"),
      ]
    }
    let always = [("⌘ ↵", "send"), ("esc", back)]
    guard isStack else { return always }
    let front = window.board.slots.first?.item
    let options = front?.kind == .suggestion ? 2 : front?.options?.count ?? 0
    let canPick = front.map { !$0.proposesToClose && window.board.showsOptions($0) } == true
    let pick = options > 0 && canPick ? [("1–\(min(9, options))", "pick")] : []
    return pick + [always[0], ("scroll", "next or last card"), always[1]]
  }

  var body: some View {
    HStack(spacing: 8) {
      ForEach(keys, id: \.key) { key, does in
        Text(verbatim: key).font(Type.mono(12)).foregroundStyle(Type.ink2)
          .padding(.horizontal, 6).padding(.vertical, 2)
          .background(Type.paper, in: .rect(cornerRadius: 5))
        Text(verbatim: does).padding(.trailing, 8)
      }
    }
    .font(Type.ui(14)).foregroundStyle(.white).padding(.leading, 12).padding(.trailing, 6)
    .frame(height: Overlay.footHeight).background(Glass(radius: 14))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(
      enlarged != nil ? "Escape goes back to the card." : "Command Return sends the card you are on. "
        + (isStack ? "The arrow keys bring the next or the last card. " : "")
        + "Escape goes \(back).")
  }
}
