import DeskCore
import SwiftUI

/// A picture that was taken out of its card to be looked at closely.
@Observable final class Enlarged {
  let key: Pictures.Key
  let name: String
  /// First the one from the card, then the one with all its pixels.
  var image: CGImage
  var zoom: Zoom
  /// It stands in the middle of the screen, or is on its way there; else it goes
  /// back to its card.
  var isOut = false
  /// What you can do with it is said for a moment only: it would hide the picture.
  var saysKeys = true
  /// Where on the card it comes from; nil once that is out of sight.
  var place: CGRect?
  @ObservationIgnored var dragged = CGSize.zero

  init(_ key: Pictures.Key, name: String, image: CGImage, zoom: Zoom, from place: CGRect?) {
    (self.key, self.name, self.image, self.zoom, self.place) = (key, name, image, zoom, place)
  }
}

/// It lies over everything else in the window. Only this view is laid out anew
/// while you zoom, so that keeps up with your fingers.
struct BigPicture: View {
  let enlarged: Enlarged
  @Environment(WindowParts.self) private var window

  var body: some View {
    let isOut = enlarged.isOut
    // Without a place to come from, or with "Reduce motion", it only fades.
    let place = window.isCalm() ? nil : enlarged.place
    let frame = isOut ? enlarged.zoom.frame : place ?? enlarged.zoom.frame
    Color.black.opacity(isOut ? 0.78 : 0).contentShape(.rect)
      .onTapGesture { window.shrink() }.accessibilityHidden(true)
      // Not beside it in a stack: that would grow with the picture and shift both.
      .overlay(alignment: .topLeading) {
        Image(enlarged.image, scale: 1, label: Text(verbatim: enlarged.name))
          // A small one on a card is cut off at its sides.
          .resizable().interpolation(.high).scaledToFill()
          .frame(width: frame.width, height: frame.height)
          .clipShape(.rect(cornerRadius: isOut ? 4 : 9)).contentShape(.rect)
          .spot(.enlarged, in: window)
          .onTapGesture(count: 2) { window.shrink() }
          .gesture(drag)
          .accessibilityAction(named: "Back to the card") { window.shrink() }
          .offset(x: frame.minX, y: frame.minY)
          .opacity(isOut || place != nil ? 1 : 0)
      }
      .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
  }

  private var drag: some Gesture {
    DragGesture(minimumDistance: 2, coordinateSpace: .global)
      .onChanged {
        let (now, last) = ($0.translation, enlarged.dragged)
        enlarged.dragged = now
        enlarged.zoom.move(
          by: CGSize(width: now.width - last.width, height: now.height - last.height))
      }
      .onEnded { _ in enlarged.dragged = .zero }
  }
}

extension WindowParts {
  private static let wayOut = Animation.timingCurve(0.22, 0.8, 0.26, 1, duration: 0.32)
  private static let wayBack = Animation.timingCurve(0.3, 0, 0.2, 1, duration: 0.26)

  /// `size`: of the whole picture, in its own pixels.
  func enlarge(_ key: Pictures.Key, name: String, image: CGImage, size: CGSize, on screen: CGSize) {
    guard enlarged == nil else { return }
    releaseField()
    tips.hide()
    let new = Enlarged(
      key, name: name, image: image, zoom: Zoom(of: size, on: screen),
      from: places[.picture(key)])
    enlarged = new
    // Once it lies where the one on the card was.
    Task {
      withAnimation(Self.wayOut) { new.isOut = true }
      if CGFloat(image.width) < size.width, let large = await pictures.large(key),
        enlarged === new
      {
        new.image = large
      }
    }
    Task {
      try? await Task.sleep(for: .seconds(4))
      withAnimation(.easeOut(duration: 0.4)) { new.saysKeys = false }
    }
  }

  /// Back to where it is on the card now.
  func shrink() {
    guard let enlarged, enlarged.isOut else { return }
    enlarged.place = places[.picture(enlarged.key)]
    withAnimation(Self.wayBack) {
      enlarged.isOut = false
    } completion: { [weak self] in
      if self?.enlarged === enlarged { self?.enlarged = nil }
    }
  }
}
