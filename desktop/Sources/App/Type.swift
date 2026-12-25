import AppKit
import SwiftUI

/// asyncPrompts' own fonts and colours.
enum Type {
  // MARK: colours

  static let paper = rgb(0xFBFAF7)
  static let field = rgb(0xF5F3EE)
  static let sunken = rgb(0xE9E5DC)
  static let rule = rgb(0xDDD8CD)
  static let strong = rgb(0x908B80)
  /// For words, from dark to light.
  static let ink = rgb(0x1E1C19)
  static let ink2 = rgb(0x55514A)
  static let ink3 = rgb(0x68635B)
  static let blue = rgb(0x2B44C7)
  static let tint = rgb(0xE4E8F8)

  /// `hex` as on the web page: two digits each for red, green and blue.
  static func rgb(_ hex: Int) -> Color {
    Color(
      red: Double(hex >> 16) / 255, green: Double(hex >> 8 & 255) / 255,
      blue: Double(hex & 255) / 255)
  }

  // MARK: fonts

  static func serif(_ size: CGFloat, _ weight: CGFloat = 400, italic: Bool = false) -> Font {
    make(italic ? newsreaderItalic : newsreader, size, weight, hasOpticalSize: true)
  }
  static func ui(_ size: CGFloat, _ weight: CGFloat = 400) -> Font {
    make(instrumentSans, size, weight)
  }
  /// The same for AppKit's own views.
  static func field(_ size: CGFloat) -> NSFont {
    instrumentSans.map { vary($0, [wght: 400], size) as NSFont } ?? .systemFont(ofSize: size)
  }
  static func mono(_ size: CGFloat) -> Font {
    guard let plexMono else { return .system(size: size, design: .monospaced) }
    return Font(CTFontCreateWithFontDescriptor(plexMono, size, nil))
  }

  private static let newsreader = load("newsreader-latin-opsz-normal")
  private static let newsreaderItalic = load("newsreader-latin-opsz-italic")
  private static let instrumentSans = load("instrument-sans-latin-wght-normal")
  private static let plexMono = load("ibm-plex-mono-latin-400-normal")

  private static func load(_ file: String) -> CTFontDescriptor? {
    guard let url = Bundle.main.url(forResource: file, withExtension: "woff2") else { return nil }
    let found = CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor]
    return found?.first
  }

  /// macOS' own font if the file is missing.
  private static func make(
    _ font: CTFontDescriptor?, _ size: CGFloat, _ weight: CGFloat, hasOpticalSize: Bool = false
  ) -> Font {
    guard let font else { return .system(size: size) }
    var axes = [wght: weight]
    if hasOpticalSize { axes[opsz] = min(72, max(6, size)) }
    return Font(vary(font, axes, size))
  }

  private static func vary(_ font: CTFontDescriptor, _ axes: [Int: CGFloat], _ size: CGFloat)
    -> CTFont
  {
    let varied = CTFontDescriptorCreateCopyWithAttributes(
      font, [kCTFontVariationAttribute: axes] as CFDictionary)
    return CTFontCreateWithFontDescriptor(varied, size, nil)
  }

  /// The names of the fonts' axes, as the numbers Core Text wants.
  private static let wght = 0x7767_6874
  private static let opsz = 0x6F70_737A
}
