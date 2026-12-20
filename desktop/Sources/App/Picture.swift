import SwiftUI

private struct IsPictureKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
  /// True while a picture is drawn: text fields, scroll views, menus and glass,
  /// which no picture can hold, are then replaced by plain drawings.
  var isPicture: Bool {
    get { self[IsPictureKey.self] }
    set { self[IsPictureKey.self] = newValue }
  }
}

private struct ScrolledKey: EnvironmentKey { static let defaultValue: CGFloat = 0 }
private struct HasPaperKey: EnvironmentKey { static let defaultValue = true }
extension EnvironmentValues {
  /// How far the text of the front card is scrolled, for a picture of it.
  var scrolled: CGFloat {
    get { self[ScrolledKey.self] }
    set { self[ScrolledKey.self] = newValue }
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
    content: view.environment(\.isPicture, true).environment(\.colorScheme, .light))
  renderer.scale = scale
  return renderer.cgImage
}

/// As tall as its content, up to `most`, or to the room it is given; then it
/// scrolls, and an edge with more behind it fades.
struct Scroller<Content: View>: View {
  var most: CGFloat?
  /// As tall as it may get, whatever is in it.
  var isFull = false
  @ViewBuilder let content: Content
  @Environment(\.isPicture) private var isPicture
  @Environment(\.scrolled) private var scrolled
  @Environment(\.hasPaper) private var hasPaper
  private let more = State(initialValue: More())

  private struct More: Equatable {
    var above = false
    var below = false
  }

  var body: some View {
    if isPicture {
      CutText(by: scrolled) {
        content
        cover
        cover.scaleEffect(y: -1)
      }
      .frame(maxHeight: most).clipped()
    } else {
      ScrollView { content }.scrollBounceBehavior(.basedOnSize)
        .onScrollGeometryChange(for: More.self) { text in
          let top = text.contentOffset.y
          return More(
            above: top > 1, below: text.contentSize.height - top - text.containerSize.height > 1)
        } action: {
          more.wrappedValue = $1
        }
        .mask(fade(more.wrappedValue))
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

/// A text in a picture, cut off where it is in the scroll view: the text, then
/// what lies over its upper and its lower edge where there is more of it.
/// `ViewThatFits` would build a long text twice.
private struct CutText: Layout {
  /// How far it is scrolled.
  var by: CGFloat
  static let edge: CGFloat = 36

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) -> CGSize {
    let text = subviews[0].sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
    return CGSize(width: text.width, height: min(text.height, proposal.height ?? text.height))
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Void
  ) {
    let whole = ProposedViewSize(width: bounds.width, height: nil)
    let below = subviews[0].sizeThatFits(whole).height - by - bounds.height
    subviews[0].place(at: CGPoint(x: bounds.minX, y: bounds.minY - by), proposal: whole)
    func cover(_ view: LayoutSubview, at y: CGFloat, if isCut: Bool) {
      let size = CGSize(width: bounds.width, height: isCut ? Self.edge : 0)
      view.place(at: CGPoint(x: bounds.minX, y: y), proposal: ProposedViewSize(size))
    }
    // A point too far out, or a row of pixels would be left at the very edge.
    cover(subviews[1], at: bounds.minY - 1, if: by > 1)
    cover(subviews[2], at: bounds.maxY + 1 - (below > 1 ? Self.edge : 0), if: below > 1)
  }
}

private struct ScrollerHeight: ViewModifier {
  let most: CGFloat?
  let isFull: Bool
  func body(content: Content) -> some View {
    if let most {
      content.frame(height: isFull ? most : nil)
        .frame(maxHeight: most).fixedSize(horizontal: false, vertical: true)
    } else {
      // `FitColumn` gives it less than it asks for.
      content.frame(minHeight: 0, idealHeight: isFull ? 5000 : nil)
    }
  }
}
