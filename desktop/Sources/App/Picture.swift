import SwiftUI

nonisolated private struct IsPictureKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
  /// True while `ImageRenderer` draws a picture: text fields, scroll views, menus,
  /// glass and AppKit's own views, which it can't draw, are then replaced by plain
  /// drawings.
  var isPicture: Bool {
    get { self[IsPictureKey.self] }
    set { self[IsPictureKey.self] = newValue }
  }
}

private struct SeenTextKey: EnvironmentKey { static let defaultValue: SeenText? = nil }
private struct PictureRoomKey: EnvironmentKey { static let defaultValue: CGFloat? = nil }
private struct HasPaperKey: EnvironmentKey { static let defaultValue = true }
extension EnvironmentValues {
  /// The text of the front card as it is on screen, for a picture of the card.
  var seenText: SeenText? {
    get { self[SeenTextKey.self] }
    set { self[SeenTextKey.self] = newValue }
  }
  /// How tall the card in a picture can get, so that no text is drawn which can't be seen.
  var pictureRoom: CGFloat? {
    get { self[PictureRoomKey.self] }
    set { self[PictureRoomKey.self] = newValue }
  }
  /// Whether a picture of a card holds its paper too, or only what is on it.
  var hasPaper: Bool {
    get { self[HasPaperKey.self] }
    set { self[HasPaperKey.self] = newValue }
  }
}

/// A picture of a view, made by the app itself; the screen is never captured.
func picture(_ view: some View, scale: CGFloat) -> CGImage? {
  let renderer = ImageRenderer(
    content: view.environment(\.isPicture, true).environment(\.colorScheme, Type.isDark ? .dark : .light))
  renderer.scale = scale
  return renderer.cgImage
}

/// What can be seen of a text that is scrolled.
struct SeenText {
  let image: CGImage
  let size: CGSize
  let hasMoreBelow: Bool
}

/// As tall as its content, up to `most`, or to the room it is given; then it
/// scrolls, and an edge with more behind it fades.
struct Scroller<Content: View>: View {
  var most: CGFloat?
  /// As tall as it may get, whatever is in it.
  var isFull = false
  /// Told when the text leaves its top, and when it is back there.
  var onScroll: (Bool) -> Void = { _ in }
  var keeper: PlaceKeeper?
  /// The card whose text it is: when that is long, a button goes to its end.
  var card: String?
  @ViewBuilder let content: Content
  @Environment(\.isPicture) private var isPicture
  @Environment(\.seenText) private var seen
  @Environment(\.hasPaper) private var hasPaper
  private let more = State(initialValue: More())

  private struct More: Equatable {
    var above = false
    var below = false
    /// More than twice what can be seen, and you are not at its end.
    var isFarFromEnd = false
  }
  private enum Whole { case text }

  var body: some View {
    if isPicture, let seen {
      Image(decorative: seen.image, scale: 1).resizable()
        .frame(width: seen.size.width, height: seen.size.height)
        .overlay(alignment: .top) { cover.frame(height: CutText.edge) }
        .overlay(alignment: .bottom) {
          if seen.hasMoreBelow { cover.scaleEffect(y: -1).frame(height: CutText.edge) }
        }
    } else if isPicture {
      CutText(isFull: isFull) {
        content
        cover.scaleEffect(y: -1)
      }
      .frame(height: isFull ? most : nil).frame(maxHeight: most).clipped()
    } else {
      ScrollViewReader { place in
        ScrollView { content.background(alignment: .topLeading) { keeper }.id(Whole.text) }
          .scrollBounceBehavior(.basedOnSize)
          .onScrollGeometryChange(for: More.self) { text in
            let top = text.contentOffset.y
            let seen = text.containerSize.height
            let below = text.contentSize.height - top - seen
            return More(
              above: top > 1, below: below > 1,
              isFarFromEnd: below > 24 && text.contentSize.height > 2 * seen)
          } action: {
            more.wrappedValue = $1
            if $0.above != $1.above { onScroll($1.above) }
          }
          // A lazy stack may bring it back where it was, and then nothing new is said.
          .onAppear { if more.wrappedValue.above { onScroll(true) } }
          .mask(fade(more.wrappedValue))
          .overlay(alignment: .bottom) {
            if let card, more.wrappedValue.isFarFromEnd {
              EndButton(card: card) { place.scrollTo(Whole.text, anchor: .bottom) }
            }
          }
      }
      .modifier(ScrollerHeight(most: most, isFull: isFull))
    }
  }

  /// In a picture, paper over the text looks the same as the mask; without
  /// paper below, the text is rubbed out. To draw a mask, macOS would draw the
  /// whole card again and again, in 8 MB more.
  private var cover: some View {
    LinearGradient(colors: [Type.paper, Type.paper.opacity(0)], startPoint: .top, endPoint: .bottom)
      .blendMode(hasPaper ? .normal : .destinationOut)
  }

  private func fade(_ more: More) -> some View {
    VStack(spacing: 0) {
      edge(isFaded: more.above)
      Color.black
      edge(isFaded: more.below).scaleEffect(y: -1)
    }
  }
  private func edge(isFaded: Bool) -> some View {
    LinearGradient(
      colors: [.black.opacity(isFaded ? 0 : 1), .black], startPoint: .top, endPoint: .bottom
    )
    .frame(height: CutText.edge)
  }
}

/// Over the text's lower edge, so that nothing moves when it comes or goes.
private struct EndButton: View {
  let card: String
  let go: () -> Void
  @Environment(WindowParts.self) private var window

  var body: some View {
    Button(action: go) {
      HStack(spacing: 7) {
        Image(systemName: "arrow.down.to.line").font(.system(size: 11, weight: .semibold))
        Text("Scroll to end").font(Type.ui(13.5, 500))
      }
      .foregroundStyle(Type.ink).padding(.horizontal, 14).frame(height: 32)
      .background(Type.field.shadow(.drop(color: .black.opacity(0.25), radius: 5, y: 3)), in: .capsule)
      .overlay(Capsule().strokeBorder(Type.strong)).contentShape(.capsule)
    }
    .spot(.toEnd(card), in: window).onDisappear { window.places[.toEnd(card)] = nil }
    .padding(.bottom, 4)
  }
}

/// The beginning of a text in a picture: the text, then what lies over its lower
/// edge where there is more of it. `ViewThatFits` would build a long text twice.
private struct CutText: Layout {
  static let edge: CGFloat = 36
  /// As in `ScrollerHeight`: as tall as it may get, though it holds less.
  let isFull: Bool

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) -> CGSize {
    let text = subviews[0].sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
    let height = isFull ? ScrollerHeight.full : text.height
    return CGSize(width: text.width, height: min(height, proposal.height ?? height))
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Void
  ) {
    let whole = ProposedViewSize(width: bounds.width, height: nil)
    let below = subviews[0].sizeThatFits(whole).height - bounds.height
    subviews[0].place(at: CGPoint(x: bounds.minX, y: bounds.minY), proposal: whole)
    let size = CGSize(width: bounds.width, height: below > 1 ? Self.edge : 0)
    // A point too far out, or a row of pixels would be left at the very edge.
    subviews[1].place(
      at: CGPoint(x: bounds.minX, y: bounds.maxY + 1 - size.height),
      proposal: ProposedViewSize(size))
  }
}

private struct ScrollerHeight: ViewModifier {
  let most: CGFloat?
  let isFull: Bool
  /// More than any window has room for.
  nonisolated static let full: CGFloat = 5000
  func body(content: Content) -> some View {
    if let most {
      content.frame(height: isFull ? most : nil)
        .frame(maxHeight: most).fixedSize(horizontal: false, vertical: true)
    } else {
      // `FitColumn` gives it less than it asks for.
      content.frame(minHeight: 0, idealHeight: isFull ? Self.full : nil)
    }
  }
}
