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

/// How far a text is scrolled.
struct Scrolled {
  var by: CGFloat = 0
  var isAtEnd = false
}
private struct ScrolledKey: EnvironmentKey { static let defaultValue = Scrolled() }
extension EnvironmentValues {
  /// In a picture of the front card, whose text is drawn as it is on screen.
  var scrolled: Scrolled {
    get { self[ScrolledKey.self] }
    set { self[ScrolledKey.self] = newValue }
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
  private let more = State(initialValue: More())

  private struct More: Equatable {
    var above = false
    var below = false
  }

  var body: some View {
    if isPicture {
      ViewThatFits(in: .vertical) {
        content
        content.fixedSize(horizontal: false, vertical: true).offset(y: -scrolled.by)
          .frame(minHeight: 0, maxHeight: most ?? .infinity, alignment: .top).clipped()
          .mask(fade(More(above: scrolled.by > 1, below: !scrolled.isAtEnd)))
      }
      .frame(maxHeight: most)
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
    .frame(height: 36)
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
