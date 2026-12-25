import DeskCore
import SwiftUI

/// Every card of the project as a line; a click opens it, and folds it again.
struct ListView: View {
  let desk: Desk
  let width: CGFloat
  @Environment(WindowParts.self) private var window
  @Environment(\.isPicture) private var isPicture

  /// Room below the last card, so it can be scrolled out of the dark.
  private static let below: CGFloat = 90
  /// The name of the coordinates that lie on the cards and scroll with them.
  nonisolated static let space = "cards"

  private struct Shown: Hashable {
    var project: String?
    var arrangement: Arrangement
  }
  /// What decides where the cards lie.
  private struct Place: Equatable {
    var section: String
    var id: String
    var isUnfolded: Bool
    var isBrief: Bool
    /// Rewritten, a card can be much shorter.
    var version: Int
  }
  private var places: [Place] {
    window.board.sections.flatMap { section in
      section.items.map {
        Place(
          section: section.title, id: $0.id, isUnfolded: window.board.isUnfolded($0),
          isBrief: $0.isBrief, version: $0.version)
      }
    }
  }

  var body: some View {
    if isPicture {
      Color.clear.overlay(alignment: .top) {
        padded(VStack(alignment: .leading, spacing: 12) { sections })
          .fixedSize(horizontal: false, vertical: true)
      }
      .clipped()
    } else {
      ScrollViewReader { list in
        scroller.onChange(of: window.found, initial: true) {
          guard let found = window.found else { return }
          list.scrollTo(found, anchor: .top)
          window.found = nil
        }
        // Not before all cards have come: the list would be too short.
        .onChange(of: window.visit.isLoaded ? shown : nil, initial: true) {
          guard window.visit.isLoaded, window.found == nil, let place = window.board.listPlace
          else { return }
          window.goBack(to: place) { list.scrollTo($0, anchor: .top) }
        }
      }
    }
  }

  private var scroller: some View {
    ScrollView { padded(LazyVStack(alignment: .leading, spacing: 12) { sections }) }
      .onScrollGeometryChange(for: CGFloat.self) { list in
        let hidden = list.contentSize.height - Self.below - list.contentOffset.y
        return max(0, min(Dusk.height, hidden - list.containerSize.height + Dusk.height))
          .rounded()
      } action: {
        window.reach = $1
      }
      .onScrollGeometryChange(for: CGFloat.self) { list in
        max(0, min(1, (list.contentOffset.y / 2).rounded() / 20))
      } action: {
        window.under = $1
      }
      .onScrollGeometryChange(for: ListMoves.Reach.self) { list in
        .init(
          offset: list.contentOffset.y,
          end: max(0, list.contentSize.height - list.containerSize.height))
      } action: {
        window.moves.reaches($1, after: $0, at: .now)
      }
      .onChange(of: places, initial: true) { window.moves.rearranged(at: .now) }
      .spot(.list, in: window)
      // Another project's card with the same id is another card.
      .id(shown)
  }

  private var shown: Shown {
    Shown(project: desk.current, arrangement: window.board.arrangement)
  }

  private func padded(_ list: some View) -> some View {
    list.frame(width: width).padding(.top, 14).padding(.bottom, Self.below)
      .coordinateSpace(.named(Self.space))
  }

  private var sections: some View {
    ForEach(window.board.sections, id: \.title) { section in
      // Behind an icon there is only one, and the window's title says which.
      if window.board.arrangement.isHome { heading(section.title, section.items.count) }
      ForEach(section.items, id: \.id) { item in
        Group {
          if window.board.big?.id == item.id {
            Color.clear.frame(height: window.places[.card(item.id)]?.height)
          } else if window.board.isUnfolded(item) {
            CardBody(desk: desk, item: item, style: .listed)
              .background { place(of: item, isOpen: true) }
          } else {
            FoldedCard(item: item).background { place(of: item, isOpen: false) }
          }
        }
        .background(Type.paper, in: .rect(cornerRadius: 16))
        .edged(16)
        .transition(.opacity)
      }
    }
  }

  /// On the card itself, it would keep the list from closing up. The view it had
  /// before it was opened or folded is put aside, and must not say where.
  private func place(of item: Item, isOpen: Bool) -> some View {
    Color.clear.spot(.card(item.id), in: window) { window.board.isUnfolded(item) == isOpen }
      .onAppear { if !isPicture { window.laidOut[item.id, default: 0] += 1 } }
      .onDisappear {
        if !isPicture { window.laidOut[item.id] = window.laidOut[item.id].flatMap { $0 > 1 ? $0 - 1 : nil } }
      }
  }

  private func heading(_ title: String, _ count: Int) -> some View {
    HStack(spacing: 12) {
      Text(verbatim: title).font(Type.serif(23, 500))
      Text(verbatim: "\(count)").font(Type.ui(13, 600))
        .padding(.horizontal, 9).padding(.vertical, 3)
        .background(.black.opacity(0.4), in: .capsule)
      Color.white.opacity(0.4).frame(height: 1)
    }
    .foregroundStyle(.white).shade().padding(.top, 8)
    .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
  }
}

/// A card as one line; a press opens it.
private struct FoldedCard: View {
  let item: Item
  @Environment(WindowParts.self) private var window

  var body: some View {
    Button {
      window.clickFolded(item.id)
    } label: {
      HStack(spacing: 10) {
        Tags(item: item)
        Text(verbatim: item.shownTitle).font(Type.serif(19, 500)).lineLimit(1)
        Spacer()
        Image(systemName: "chevron.down").modifier(TopIcon()).accessibilityHidden(true)
      }
      .foregroundStyle(Type.ink).padding(.horizontal, 22).frame(height: 54).contentShape(.rect)
    }
    .accessibilityHint("Opens the card")
  }
}

/// The card's kind and priority, and its project while every one is shown.
struct Tags: View {
  let item: Item
  @Environment(WindowParts.self) private var window

  static func meaning(of priority: Int) -> String {
    switch priority {
    case 1: "highest priority"
    case 2: "medium priority"
    default: "low priority"
    }
  }

  var body: some View {
    HStack(spacing: 8) {
      if let project = window.board.desk.projectName(of: item.id) {
        Label {
          Text(verbatim: project).lineLimit(1).truncationMode(.middle).frame(maxWidth: 180)
        } icon: {
          Image(systemName: "folder")
        }
        .labelStyle(.titleAndIcon).font(Type.mono(12.5)).foregroundStyle(Type.ink2)
        .accessibilityLabel(Text(verbatim: "Project \(project)"))
      }
      Text(verbatim: item.kindName).font(Type.ui(13)).foregroundStyle(Type.ink2)
        .padding(.horizontal, 10).padding(.vertical, 3)
        .overlay(Capsule().strokeBorder(Type.strong))
      if let priority = item.shownPriority {
        let isFirst = priority == 1
        Text(verbatim: "P\(priority)").font(Type.ui(12.5, 600))
          .foregroundStyle(isFirst ? Type.blue : Type.ink2)
          .padding(.horizontal, 7).padding(.vertical, 3)
          .background(isFirst ? Type.tint : Type.sunken, in: .rect(cornerRadius: 6))
          .accessibilityLabel(Self.meaning(of: priority))
      }
    }
    .fixedSize()
  }
}
