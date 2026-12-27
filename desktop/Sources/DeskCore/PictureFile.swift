import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// A picture from a card, made no larger than it is shown.
public struct Picture: Sendable {
  public let image: CGImage
  /// Of the whole picture, upright, in its own pixels.
  public let size: CGSize
}

/// Why a picture is not shown.
public enum PictureProblem: Error, Equatable, Sendable {
  case hub(code: String)
  /// Not a picture of a type the hub allows, or damaged.
  case unreadable
  case tooLarge

  init(_ error: any Error) {
    self = error as? PictureProblem ?? .hub(code: (error as? HubError)?.code ?? "")
  }

  public var words: String {
    switch self {
    case .hub("gone"): "asyncPrompts can't be reached, so this picture can't be shown."
    case .hub("not_found"): "This picture is no longer there."
    case .hub("rate_limited"): "That was a lot at once. Wait a moment and try again."
    case .hub: "This picture couldn't be loaded."
    case .unreadable: "This picture can't be read."
    case .tooLarge: "This picture is too large to show here. The web page can show it."
    }
  }
  /// Asking again may help.
  public var canRetry: Bool {
    if case .hub(let code) = self { code != "not_found" } else { false }
  }
}

/// Reads picture files. An AI agent chose them, so nothing in them is trusted.
enum PictureFile {
  /// The picture in the hub's reply (`ImageResult`), made to fit into `box` points
  /// of a screen with `scale` pixels each. Takes a while, so never on the main thread.
  @concurrent static func read(_ reply: Data, into box: CGSize, scale: CGFloat) async throws -> Picture {
    try read(reply) { size in
      let shown = fit(size, into: box)
      return max(shown.width, shown.height) * scale
    }
  }

  /// The same with up to `most` pixels, for a picture that is enlarged.
  @concurrent static func read(_ reply: Data, most: CGFloat) async throws -> Picture {
    try read(reply) { size in
      max(size.width, size.height) * min(1, (most / (size.width * size.height)).squareRoot())
    }
  }

  /// `side`: how many pixels the longer side of a picture of this size gets.
  private static func read(_ reply: Data, side: (CGSize) -> CGFloat) throws -> Picture {
    guard let file = (try? JSONDecoder().decode(ImageResult.self, from: reply))?.data else {
      throw PictureProblem.unreadable
    }
    let (source, size, _) = try open(file)
    let image = try unpack(source, side: min(side(size), max(size.width, size.height)))
    return Picture(image: image.drawn(side: nil), size: size)
  }

  /// The picture in the file, which is not unpacked yet, and its size, upright.
  static func open(_ file: Data) throws -> (source: CGImageSource, size: CGSize, type: UTType) {
    // Asked before macOS looks at the file, which then has to agree.
    guard readsOnlyAllowedTypes, let type = type(of: file),
      let source = CGImageSourceCreateWithData(file as CFData, uncached),
      CGImageSourceGetType(source) as String? == type.identifier,
      let about = CGImageSourceCopyPropertiesAtIndex(source, 0, uncached) as? [CFString: Any],
      let width = about[kCGImagePropertyPixelWidth] as? Int,
      let height = about[kCGImagePropertyPixelHeight] as? Int
    else { throw PictureProblem.unreadable }

    let png = about[kCGImagePropertyPNGDictionary] as? [CFString: Any]
    let isInterlaced = png?[kCGImagePropertyPNGInterlaceType] as? Int ?? 0 != 0
    let unpacksWhole = isInterlaced || type != .png && type != .jpeg
    guard allows(width, height, unpacksWhole: unpacksWhole) else { throw PictureProblem.tooLarge }

    // From 5 on, the picture lies on its side in the file.
    let isSideways = about[kCGImagePropertyOrientation] as? Int ?? 1 >= 5
    let size = isSideways ? CGSize(width: height, height: width) : CGSize(width: width, height: height)
    return (source, size, type)
  }

  /// The picture, upright, with so many pixels on its longer side.
  static func unpack(_ source: CGImageSource, side: CGFloat) throws -> CGImage {
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: side.rounded(),
      kCGImageSourceShouldCacheImmediately: true,
    ]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    else { throw PictureProblem.unreadable }
    return image
  }

  /// macOS can read many more types, each with its own code for a bad file to attack.
  /// This holds for the whole app and as long as it runs, and can be said only once.
  private static let readsOnlyAllowedTypes: Bool = {
    let types = [UTType.png, .jpeg, .gif, .webP].map(\.identifier)
    return CGImageSourceSetAllowableTypes(types as CFArray) == noErr
  }()

  private static var uncached: CFDictionary { [kCGImageSourceShouldCache: false] as CFDictionary }

  /// The type by its first bytes, as the hub tells them (src/core/attachments.ts).
  static func type(of file: Data) -> UTType? {
    func has(_ bytes: [UInt8], at start: Int = 0) -> Bool { file.dropFirst(start).starts(with: bytes) }
    if has([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) { return .png }
    if has([0xFF, 0xD8, 0xFF]) { return .jpeg }
    if has([0x47, 0x49, 0x46, 0x38]) { return .gif }
    if has([0x52, 0x49, 0x46, 0x46]) && has([0x57, 0x45, 0x42, 0x50], at: 8) { return .webP }
    return nil
  }

  /// PNG and JPEG are scaled down as they are read: a photo of 48 million pixels took
  /// 40 MB for a moment. The rest is unpacked whole first, at 5 to 9 bytes a pixel, so
  /// no more than a 4K screen has.
  static func allows(_ width: Int, _ height: Int, unpacksWhole: Bool) -> Bool {
    let (pixels, isHuge) = width.multipliedReportingOverflow(by: height)
    return width > 0 && height > 0 && !isHuge && pixels <= (unpacksWhole ? 8_500_000 : 50_000_000)
  }

  /// How large a picture is shown: whole, and never larger than it is.
  static func fit(_ size: CGSize, into box: CGSize) -> CGSize {
    let share = min(1, box.width / size.width, box.height / size.height)
    return CGSize(width: max(1, size.width * share), height: max(1, size.height * share))
  }
}

extension CGImage {
  /// A copy with the pixels of the main screen; with a `side`, no longer than that.
  /// macOS turns any other picture into such a copy itself when it is shown, and keeps
  /// it: 2 MB more each time the same card was opened.
  func drawn(side: Int?) -> CGImage {
    let share = min(1, CGFloat(side ?? .max) / CGFloat(max(width, height)))
    let size = CGSize(
      width: max(1, (CGFloat(width) * share).rounded()),
      height: max(1, (CGFloat(height) * share).rounded()))
    let context = CGContext(
      data: nil, width: Int(size.width), height: Int(size.height), bitsPerComponent: 8,
      bytesPerRow: 0, space: CGDisplayCopyColorSpace(CGMainDisplayID()),
      bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGImageByteOrderInfo.order32Little.rawValue)
    context?.interpolationQuality = .high
    context?.draw(self, in: CGRect(origin: .zero, size: size))
    return context?.makeImage() ?? self
  }
}
