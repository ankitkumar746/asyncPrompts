import AppKit
import DeskCore
import SwiftUI

/// Which info box is shown. The window reports the pointer, also while another
/// app is in front; only a change draws anything.
@Observable final class Tips {
  private(set) var shown: InfoSpot?
  /// The project's path was copied from the box that is shown.
  private(set) var isCopied = false
  /// The app's own check has another one: the real one belongs to the person.
  @ObservationIgnored var pasteboard = NSPasteboard.general
  @ObservationIgnored private var aim: InfoSpot?
  @ObservationIgnored private var later: Task<Void, Never>?

  /// `places` and `box` are where things lie in the window; see `InfoBox`.
  func point(at pointer: CGPoint?, in places: [InfoSpot: CGRect], box: CGRect?) {
    let next = InfoBox.spot(at: pointer, in: places, shown: shown, box: box)
    guard next != aim else { return }
    aim = next
    later?.cancel()
    guard next != shown else { return }
    later = Task { [weak self, delay = InfoBox.delay(from: shown, to: next)] in
      try? await Task.sleep(for: delay)
      guard !Task.isCancelled, let self else { return }
      isCopied = false
      shown = next
    }
  }

  func hide() {
    later?.cancel()
    aim = nil
    if shown != nil { shown = nil }
  }

  func copy(_ path: String) {
    pasteboard.clearContents()
    isCopied = pasteboard.setString(path, forType: .string)
  }
}

/// The small box that says what the thing under the pointer is.
struct TipLayer: View {
  let desk: Desk
  @Environment(WindowParts.self) private var window

  var body: some View {
    ZStack(alignment: .topLeading) {
      Color.clear.allowsHitTesting(false)
      if let spot = window.tips.shown, let place = window.infoPlaces[spot] {
        Tip(desk: desk, spot: spot, place: place).id(spot).transition(.opacity)
      }
    }
    .animation(.easeOut(duration: 0.12), value: window.tips.shown)
    // VoiceOver reads the buttons themselves.
    .accessibilityHidden(true)
  }
}

private struct Tip: View {
  let desk: Desk
  let spot: InfoSpot
  let place: CGRect
  @Environment(WindowParts.self) private var window

  var body: some View {
    let isBeside = spot == .working || spot == .resolved
    Group {
      if spot == .project {
        project.spot(.box, in: window).alignmentGuide(.leading) { _ in -place.minX }
          .alignmentGuide(.top) { _ in -(place.maxY + 15) }
      } else {
        Text(verbatim: spot == .message ? desk.reach.words : spot.words).font(Type.ui(13.5, 500))
          .padding(.horizontal, 12).padding(.vertical, 7).tipBox().allowsHitTesting(false)
          .spot(.box, in: window)
          .alignmentGuide(.leading) { isBeside ? -(place.maxX + 12) : $0.width / 2 - place.midX }
          .alignmentGuide(.top) { isBeside ? $0.height / 2 - place.midY 
            // Below that one are the keys.
            : spot == .message ? $0.height - place.minY + 12 : -(place.maxY + 17) }
      }
    }
    .fixedSize()
  }

  private var project: some View {
    let path = desk.projects.first { $0.key == desk.current }?.path
    let isCopied = window.tips.isCopied
    return VStack(alignment: .leading, spacing: 7) {
      Text(verbatim: spot.words).font(Type.ui(13.5, 600))
      if let path {
        HStack(spacing: 12) {
          Text(verbatim: shortPath(path)).font(Type.mono(13)).foregroundStyle(Type.ink2)
          Button {
            window.tips.copy(fullPath(path))
          } label: {
            Label(
              isCopied ? "Copied" : "Copy full path",
              systemImage: isCopied ? "checkmark" : "doc.on.doc"
            )
            .font(Type.ui(13, 500)).foregroundStyle(Type.blue).contentShape(.rect)
          }
        }
        .lineLimit(1)
      }
    }
    .padding(.horizontal, 14).padding(.vertical, 11).tipBox()
  }
}

extension View {
  /// The paper of a small box over the window.
  func tipBox() -> some View {
    foregroundStyle(Type.ink).background(
      RoundedRectangle(cornerRadius: 9)
        .fill(Type.paper.shadow(.drop(color: .black.opacity(0.4), radius: 12, y: 5)))
    )
    .edged(9)
  }
}

/// Tells where the pointer is in the window, from the upper left corner; nil when
/// it is not in there.
final class PointerView: NSView {
  var onMove: ((CGPoint?) -> Void)?
  /// False in the app's own check: the pointer belongs to the person at the Mac.
  var follows = true

  /// Clicks are for what lies below.
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    trackingAreas.forEach(removeTrackingArea)
    guard follows else { return }
    addTrackingArea(
      NSTrackingArea(
        rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeAlways, .inVisibleRect],
        owner: self))
  }
  override func mouseMoved(with event: NSEvent) {
    let place = convert(event.locationInWindow, from: nil)
    onMove?(CGPoint(x: place.x, y: bounds.height - place.y))
  }
  override func mouseExited(with event: NSEvent) { onMove?(nil) }
}
