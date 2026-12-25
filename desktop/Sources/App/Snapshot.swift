import DeskCore
import IOSurface
import SwiftUI

/// A picture of a card for `Motion`. The processor draws it into memory that the
/// screen shows as it is. `picture` would have the graphics card draw it, and
/// what that needs takes 40 MB and more; an image would be copied once more.
struct Snapshot {
  let surface: IOSurface
  /// In points.
  let size: CGSize
  typealias Spare = (_ width: Int, _ height: Int) -> IOSurface?

  /// `scale`: of the screen. `room`: how tall the card could get, as a full one
  /// is drawn less sharp (`PictureScale`). `spare`: a surface with so many
  /// pixels to draw on, if there is one.
  init?(
    _ view: some View, scale: CGFloat, room: CGFloat? = nil,
    spare: Spare = { _, _ in nil }
  ) {
    let renderer = ImageRenderer(
      content: view.environment(\.isPicture, true).environment(\.colorScheme, Type.isDark ? .dark : .light))
    var drawn: Snapshot?
    renderer.render(rasterizationScale: scale) { size, draw in
      let scale = PictureScale.of(size, on: scale, room: room)
      drawn = Snapshot(size, scale: scale, spare: spare, draw: draw)
    }
    guard let drawn else { return nil }
    self = drawn
  }

  private init?(_ size: CGSize, scale: CGFloat, spare: Spare, draw: (CGContext) -> Void) {
    let (width, height) = (Int((size.width * scale).rounded()), Int((size.height * scale).rounded()))
    guard width > 0, height > 0, let colors = CGColorSpace(name: CGColorSpace.sRGB),
      let surface = spare(width, height)
        ?? IOSurface(properties: [
          .width: width, .height: height, .bytesPerElement: 4,
          .pixelFormat: kCVPixelFormatType_32BGRA,
        ])
    else { return nil }
    surface.lock(options: [], seed: nil)
    defer { surface.unlock(options: [], seed: nil) }
    guard
      let sheet = CGContext(
        data: surface.baseAddress, width: width, height: height, bitsPerComponent: 8,
        bytesPerRow: surface.bytesPerRow, space: colors,
        bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue
          | CGBitmapInfo.byteOrder32Little.rawValue)
    else { return nil }
    sheet.clear(CGRect(x: 0, y: 0, width: width, height: height))
    sheet.scaleBy(x: scale, y: scale)
    draw(sheet)
    // Else the colours would change a little when the real card is shown.
    colors.copyPropertyList().map {
      IOSurfaceSetValue(surface as IOSurfaceRef, kIOSurfaceColorSpace, $0)
    }
    self.surface = surface
    self.size = size
  }
}
