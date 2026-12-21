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

/// A picture of a view, made by the app itself; the screen is never captured.
func picture(_ view: some View, scale: CGFloat) -> CGImage? {
  let renderer = ImageRenderer(
    content: view.environment(\.isPicture, true).environment(\.colorScheme, .light))
  renderer.scale = scale
  return renderer.cgImage
}

/// As tall as its content, up to `most`; then it scrolls, and an edge with more
/// behind it fades.
struct Scroller<Content: View>: View {
  let most: CGFloat
  /// `most` tall whatever is in it.
  var isFull = false
  /// Told when the text leaves its top, and when it is back there.
  var onScroll: (Bool) -> Void = { _ in }
  @ViewBuilder let content: Content
  @Environment(\.isPicture) private var isPicture
  private let more = State(initialValue: More())

  private struct More: Equatable {
    var above = false
    var below = false
  }

  var body: some View {
    if isPicture {
      ViewThatFits(in: .vertical) {
        content
        content.fixedSize(horizontal: false, vertical: true)
          .frame(height: most, alignment: .top).clipped().mask(fade(More(below: true)))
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
          if $0.above != $1.above { onScroll($1.above) }
        }
        // A lazy stack may bring it back where it was, and then nothing new is said.
        .onAppear { if more.wrappedValue.above { onScroll(true) } }
        .mask(fade(more.wrappedValue))
        .frame(height: isFull ? most : nil)
        .frame(maxHeight: most).fixedSize(horizontal: false, vertical: true)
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
