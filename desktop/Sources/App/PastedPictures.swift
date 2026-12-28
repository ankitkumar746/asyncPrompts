import AppKit
import DeskCore
import SwiftUI
import UniformTypeIdentifiers

/// Pictures you pasted, small and in rows; a click shows one large. With `draft`
/// they are not sent yet, and can be taken out.
struct PastedPictures: View {
  let files: [AttachmentRef]
  let project: String?
  /// The answer they wait in, by its card, or the message.
  var draft: String?
  @Environment(WindowParts.self) private var window
  @Environment(\.isPicture) private var isPicture

  nonisolated static let size = CGSize(width: 96, height: 64)

  private var desk: Desk { window.board.desk }
  private var adding: Int { draft.map(desk.adding(to:)) ?? 0 }

  var body: some View {
    if let project, !files.isEmpty || adding > 0 {
      Rows {
        ForEach(Array(files.enumerated()), id: \.element.id) { index, file in
          Thumbnail(
            pictures: window.pictures, key: .init(project: project, attachment: file.id),
            name: file.name, number: index + 1, draft: draft)
        }
        ForEach(0..<adding, id: \.self) { _ in
          EmptyThumbnail().accessibilityElement().accessibilityLabel("Adding picture")
        }
      }
      .accessibilityElement(children: .contain).accessibilityLabel("Pictures")
      .onChange(of: files.count) { before, now in
        if draft != nil, now > before, !isPicture {
          AccessibilityNotification.Announcement("Picture added").post()
        }
      }
    }
  }
}

private struct EmptyThumbnail: View {
  var body: some View {
    RoundedRectangle(cornerRadius: 8).fill(Type.sunken)
      .overlay { Image(systemName: "photo").font(.system(size: 16)).foregroundStyle(Type.ink3) }
      .frame(width: PastedPictures.size.width, height: PastedPictures.size.height)
  }
}

private struct Thumbnail: View {
  let pictures: Pictures
  let key: Pictures.Key
  let name: String
  let number: Int
  let draft: String?
  private let isInSight = State(initialValue: false)
  @Environment(\.displayScale) private var scale
  @Environment(\.windowSize) private var windowSize
  @Environment(WindowParts.self) private var window
  /// As in `PictureOnCard`: nothing drawn in a picture may count.
  @Environment(\.isPicture) private var isDrawnOnly

  init(pictures: Pictures, key: Pictures.Key, name: String, number: Int, draft: String?) {
    (self.pictures, self.key, self.name, self.number, self.draft) = (pictures, key, name, number, draft)
  }

  var body: some View {
    content
      .overlay(alignment: .topTrailing) {
        if let draft { RemoveButton(number: number) { remove(from: draft) }.offset(x: 12, y: -12) }
      }
      .onGeometryChange(for: Bool.self) { $0.isInSight() } action: {
        guard !isDrawnOnly else { return }
        isInSight.wrappedValue = $0
        if $0 { look() } else { pictures.lookAway(from: key) }
      }
      .onAppear {
        guard !isDrawnOnly else { return }
        pictures.appeared(key)
        if isInSight.wrappedValue { look() }
      }
      .onDisappear {
        guard !isDrawnOnly else { return }
        pictures.disappeared(key)
        // Once sent it lies in the message too, and that one may have come first.
        if !pictures.isInAView(key) { window.places[.picture(key)] = nil }
      }
      .onChange(of: isLost, initial: true) {
        if isLost, !isDrawnOnly, let draft { window.board.desk.lostPicture(key.attachment, from: draft) }
      }
  }

  private var isLost: Bool {
    if case .failed(.hub("not_found")) = pictures.shown(key) { true } else { false }
  }
  private func look() { pictures.look(at: key, scale: scale, small: true) }
  private func remove(from draft: String) { window.board.desk.removePicture(key.attachment, from: draft) }

  @ViewBuilder private var content: some View {
    switch pictures.shown(key) {
    case .loading: EmptyThumbnail().accessibilityElement().accessibilityLabel("Picture \(number), loading")
    case .picture(let image, let size):
      Button {
        window.enlarge(key, name: name, image: image, size: size, on: windowSize)
      } label: {
        Image(decorative: image, scale: 1).resizable().interpolation(.high).scaledToFill()
          .frame(width: PastedPictures.size.width, height: PastedPictures.size.height)
          .clipShape(.rect(cornerRadius: 8))
          .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Type.strong))
          .contentShape(.rect)
      }
      .spot(.picture(key), in: window).pointerStyle(.zoomIn)
      .accessibilityLabel("Picture \(number): show large")
      .opacity(window.enlarged?.key == key ? 0 : 1)  // it is out there
    case .failed(let problem):
      Button {
        if problem.canRetry { pictures.retry(key, scale: scale, small: true) }
      } label: {
        Text("Couldn’t load").font(Type.ui(12)).foregroundStyle(Type.ink2)
          .frame(width: PastedPictures.size.width, height: PastedPictures.size.height)
          .background(Type.sunken, in: .rect(cornerRadius: 8)).contentShape(.rect)
      }
      .help(problem.canRetry ? "Click to try again" : problem.words)
    }
  }
}

private struct RemoveButton: View {
  let number: Int
  let remove: () -> Void

  var body: some View {
    Button(action: remove) {
      Image(systemName: "xmark").font(.system(size: 8, weight: .heavy)).foregroundStyle(Type.paper)
        .frame(width: 20, height: 20).background(Type.ink, in: .circle)
        // Seen on a dark bar as well.
        .overlay(Circle().strokeBorder(Type.paper, lineWidth: 1))
        .padding(4).contentShape(.circle)
    }
    .accessibilityLabel("Remove picture \(number)").help("Remove")
  }
}

/// As many beside each other as there is room for.
private struct Rows: Layout {
  private static let gap: CGFloat = 12

  private func perRow(_ width: CGFloat?) -> Int {
    guard let width, width.isFinite else { return .max }
    return max(1, Int((width + Self.gap) / (PastedPictures.size.width + Self.gap)))
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) -> CGSize {
    let across = min(perRow(proposal.width), subviews.count)
    guard across > 0 else { return .zero }
    let (cell, gap) = (PastedPictures.size, Self.gap)
    let down = (subviews.count + across - 1) / across
    return CGSize(
      width: CGFloat(across) * (cell.width + gap) - gap,
      height: CGFloat(down) * (cell.height + gap) - gap)
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Void
  ) {
    let across = perRow(bounds.width)
    let (cell, gap) = (PastedPictures.size, Self.gap)
    for (index, view) in subviews.enumerated() {
      let place = CGPoint(
        x: bounds.minX + CGFloat(index % across) * (cell.width + gap),
        y: bounds.minY + CGFloat(index / across) * (cell.height + gap))
      view.place(at: place, proposal: ProposedViewSize(cell))
    }
  }
}

extension NSPasteboard {
  private static let files: [NSPasteboard.ReadingOptionKey: Any] = [.urlReadingFileURLsOnly: true]
  /// What other apps copy a picture as; the best one first.
  private static let pictureTypes = [UTType.png, .jpeg, .gif, .webP, .heic, .tiff]
    .map { NSPasteboard.PasteboardType($0.identifier) }

  /// Whether there may be a picture; it is not read for that.
  var mayHoldPictures: Bool {
    availableType(from: Self.pictureTypes) != nil
      || canReadObject(
        forClasses: [NSURL.self],
        options: Self.files.merging([.urlReadingContentsConformToTypes: [UTType.image.identifier]]) {
          $1
        })
  }

  var pictures: [PastedPicture] {
    guard mayHoldPictures else { return [] }
    let files = readObjects(forClasses: [NSURL.self], options: Self.files) as? [URL] ?? []
    return PastedPicture.found(text: string(forType: .string), files: files) {
      availableType(from: Self.pictureTypes).flatMap(data(forType:))
    }
  }
}
