import AppKit
import SwiftUI

/// asyncPrompts' own fonts and colours.
enum Type {
  // MARK: colours

  /// Each is two: the one for light cards, and the one for dark cards. Which of
  /// them is drawn is decided as it is drawn.
  static let paper = pair(0xFBFAF7, 0x20222D)
  static let field = pair(0xF5F3EE, 0x191B24)
  static let sunken = pair(0xE9E5DC, 0x2B2E3B)
  static let rule = pair(0xDDD8CD, 0x363A4A)
  static let strong = pair(0x908B80, 0x6C7186)
  /// For words, from the clearest to the faintest.
  static let ink = pair(0x1E1C19, 0xECECF1)
  static let ink2 = pair(0x55514A, 0xBABCC9)
  static let ink3 = pair(0x68635B, 0x9A9DAE)
  static let blue = pair(0x2B44C7, 0xA5B4FF)
  /// Words on that blue.
  static let onBlue = pair(0xFFFFFF, 0x14173A)
  /// On the white of the bar, which is the same for both.
  static let deepBlue = rgb(0x2B44C7)
  static let tint = pair(0xE4E8F8, 0x2C3258)
  static let red = pair(0xA8281F, 0xF2A0A3)
  /// Around a dark card, which has too little shadow to stand out by.
  static let edge = Color.white.opacity(0.1)

  static func pair(_ light: Int, _ dark: Int) -> Color {
    Color(nsColor: pair(NSColor(rgb(light)), NSColor(rgb(dark))))
  }
  static func pair(_ light: NSColor, _ dark: NSColor) -> NSColor {
    NSColor(name: nil) { $0.isDark ? dark : light }
  }
  /// As the cards are now, for a layer or a picture, which don't change by themselves.
  static var isDark: Bool { NSApp.effectiveAppearance.isDark }
  static func now(_ color: Color) -> CGColor {
    var now = CGColor.clear
    NSApp.effectiveAppearance.performAsCurrentDrawingAppearance { now = NSColor(color).cgColor }
    return now
  }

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

extension NSAppearance {
  var isDark: Bool { bestMatch(from: [.aqua, .darkAqua]) == .darkAqua }
}

extension View {
  /// The thin line around the paper of a dark card or box.
  func edged(_ radius: CGFloat) -> some View { modifier(Edge(radius: radius)) }
}

private struct Edge: ViewModifier {
  let radius: CGFloat
  @Environment(\.colorScheme) private var scheme

  func body(content: Content) -> some View {
    content.overlay {
      if scheme == .dark {
        RoundedRectangle(cornerRadius: radius).strokeBorder(Type.edge).allowsHitTesting(false)
      }
    }
  }
}
