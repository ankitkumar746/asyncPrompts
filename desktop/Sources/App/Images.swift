import DeskCore
import SwiftUI

/// A picture on a card, with its name under it. It is asked for when it comes into sight.
struct CardPicture: View {
  let pictures: Pictures
  let project: String
  let attachment: AttachmentRef

  var body: some View {
    let key = Pictures.Key(project: project, attachment: attachment.id)
    // Another picture in the same place is another view, which comes and goes by itself.
    PictureOnCard(pictures: pictures, key: key, name: attachment.name).id(key)
  }
}

private struct PictureOnCard: View {
  let pictures: Pictures
  let key: Pictures.Key
  let name: String
  private let isInSight = State(initialValue: false)
  @Environment(\.displayScale) private var scale
  @Environment(\.windowSize) private var windowSize
  @Environment(WindowParts.self) private var window
  /// `ImageRenderer` never says that a view goes, so nothing drawn there may count.
  @Environment(\.isPicture) private var isDrawnOnly

  init(pictures: Pictures, key: Pictures.Key, name: String) {
    self.pictures = pictures
    self.key = key
    self.name = name
  }

  var body: some View {
    let shown = pictures.shown(key)
    VStack(alignment: .leading, spacing: 6) {
      content(shown)
        .onGeometryChange(for: Bool.self) { $0.isInSight() } action: {
          guard !isDrawnOnly else { return }
          isInSight.wrappedValue = $0
          if $0 { look() } else { pictures.lookAway(from: key) }
        }
        .onHover { if $0 { look() } }
      Text(verbatim: name).font(Type.ui(13)).foregroundStyle(Type.ink3)
        .lineLimit(1).truncationMode(.middle)
        .accessibilityHidden(shown.isPicture)  // the picture has the name
    }
    .onAppear {
      guard !isDrawnOnly else { return }
      pictures.appeared(key)
      // A lazy stack brings it back where it was, and then nothing new is said about that.
      if isInSight.wrappedValue { look() }
    }
    .onDisappear {
      guard !isDrawnOnly else { return }
      pictures.disappeared(key)
      window.places[.picture(key)] = nil
    }
  }

  private func look() { pictures.look(at: key, scale: scale) }
  private func enlarge(_ image: CGImage, _ size: CGSize) {
    window.enlarge(key, name: name, image: image, size: size, on: windowSize)
  }

  @ViewBuilder private func content(_ shown: Pictures.Shown) -> some View {
    switch shown {
    case .loading(let size?):
      empty.modifier(Place(size: size)).accessibilityLabel("Picture, loading")
    case .loading(nil):
      empty.frame(height: 140).accessibilityLabel("Picture, loading")
    case .picture(let image, let size):
      Image(image, scale: 1, label: Text(verbatim: name)).resizable().interpolation(.high)
        .modifier(Place(size: size))
        .clipShape(.rect(cornerRadius: 9))
        .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Type.rule))
        .spot(.picture(key), in: window)
        .onTapGesture(count: 2) { enlarge(image, size) }
        .help("Double-click to enlarge").pointerStyle(.zoomIn)
        .accessibilityAction(named: "Enlarge") { enlarge(image, size) }
        .opacity(window.enlarged?.key == key ? 0 : 1)  // it is out there
    case .failed(let problem):
      HStack(spacing: 12) {
        Text(problem.words).foregroundStyle(Type.ink2)
        if problem.canRetry {
          Button("Try again") { pictures.retry(key, scale: scale) }
            .buttonStyle(.plain).foregroundStyle(Type.blue)
        }
      }
      .font(Type.ui(14, 500)).padding(14).frame(maxWidth: .infinity, alignment: .leading)
      .background(Type.sunken, in: .rect(cornerRadius: 9))
    }
  }

  private var empty: some View {
    RoundedRectangle(cornerRadius: 9).fill(Type.sunken)
      .overlay { Image(systemName: "photo").font(.system(size: 22)).foregroundStyle(Type.ink3) }
      .accessibilityElement()
  }
}

/// The shape of a picture, as large as it is shown in a card or as there is room for.
private struct Place: ViewModifier {
  let size: CGSize
  func body(content: Content) -> some View {
    let fitted = Pictures.fit(size)
    content.aspectRatio(size, contentMode: .fit)
      .frame(maxWidth: fitted.width, maxHeight: fitted.height)
  }
}

/// Of the whole window, in which a picture can be enlarged.
private struct WindowSizeKey: EnvironmentKey {
  static let defaultValue = CGSize.zero
}

extension EnvironmentValues {
  var windowSize: CGSize {
    get { self[WindowSizeKey.self] }
    set { self[WindowSizeKey.self] = newValue }
  }
}

extension Pictures.Shown {
  fileprivate var isPicture: Bool { if case .picture = self { true } else { false } }
}
