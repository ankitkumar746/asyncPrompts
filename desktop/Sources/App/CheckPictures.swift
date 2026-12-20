import AppKit
import DeskCore
import SwiftUI

/// Pictures for `CheckRun`, drawn by the app from its own views.
struct PictureOrder: Decodable {
  var width: CGFloat
  var height: CGFloat
  /// Draw words on a bright desktop behind it, or on a dark one.
  var bright: Bool
  /// How much the Dock takes.
  var floor: CGFloat
  var scale: CGFloat
  /// The list's own views as they are on screen.
  var live: Bool

  /// As PNG in base64.
  func draw(_ parts: WindowParts, in panel: Panel?) -> String? {
    let image: NSBitmapImageRep?
    if live {
      image = panel?.contentView?.subviews.last.flatMap(Self.photograph)
    } else {
      let overlay = Overlay(
        desk: parts.board.desk, size: CGSize(width: width, height: height), floor: floor, left: 0)
      image = picture(overlay.background { desktop }.environment(parts), scale: scale)
        .map(NSBitmapImageRep.init(cgImage:))
    }
    return image?.representation(using: .png, properties: [:])?.base64EncodedString()
  }

  /// The list alone: what lies in a mask or on glass can't be photographed.
  private static func photograph(_ view: NSView) -> NSBitmapImageRep? {
    func find(in view: NSView) -> NSScrollView? {
      (view as? NSScrollView) ?? view.subviews.lazy.compactMap(find).first
    }
    guard let list = find(in: view)?.documentView,
      let image = list.bitmapImageRepForCachingDisplay(in: list.bounds)
    else { return nil }
    list.cacheDisplay(in: list.bounds, to: image)
    return image
  }

  /// Busy words, to see whether any of them show through.
  private var desktop: some View {
    ZStack {
      Color(white: bright ? 0.85 : 0.1)
      VStack(spacing: 9) {
        ForEach(0..<Int(height / 20), id: \.self) { _ in
          Text(verbatim: String(repeating: "text behind the window ", count: 14))
            .font(.system(size: 13, design: .monospaced)).lineLimit(1)
            .foregroundStyle(bright ? .black : .white)
        }
      }
      Color(red: 0.06, green: 0.07, blue: 0.1).opacity(0.4)
    }
  }
}
