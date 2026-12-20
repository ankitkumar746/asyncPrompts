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

/// A picture of a view, made by the app itself; the screen is never captured.
func picture(_ view: some View, scale: CGFloat) -> CGImage? {
  let renderer = ImageRenderer(
    content: view.environment(\.isPicture, true).environment(\.colorScheme, .light))
  renderer.scale = scale
  return renderer.cgImage
}

/// As tall as its content, up to `most`; then it scrolls.
struct Scroller<Content: View>: View {
  let most: CGFloat
  @ViewBuilder let content: Content
  @Environment(\.isPicture) private var isPicture

  var body: some View {
    if isPicture {
      content.fixedSize(horizontal: false, vertical: true)
        .frame(maxHeight: most, alignment: .top).clipped()
    } else {
      ScrollView { content }.scrollBounceBehavior(.basedOnSize)
        .frame(maxHeight: most).fixedSize(horizontal: false, vertical: true)
    }
  }
}
