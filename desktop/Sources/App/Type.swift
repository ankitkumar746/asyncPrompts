import SwiftUI

/// asyncPrompts' own fonts and colours.
enum Type {
  static func rgb(_ h: Int) -> Color { Color(red: Double(h >> 16) / 255, green: Double(h >> 8 & 255) / 255, blue: Double(h & 255) / 255) }
  static let paper = rgb(0xFBFAF7), field = rgb(0xF5F3EE), sunken = rgb(0xE9E5DC), rule = rgb(0xDDD8CD), strong = rgb(0x908B80), ink = rgb(0x1E1C19), ink2 = rgb(0x55514A), ink3 = rgb(0x68635B), blue = rgb(0x2B44C7), tint = rgb(0xE4E8F8)
  private static func load(_ f: String) -> CTFontDescriptor? { Bundle.main.url(forResource: f, withExtension: "woff2").flatMap { (CTFontManagerCreateFontDescriptorsFromURL($0 as CFURL) as? [CTFontDescriptor])?.first } }
  private static let news = load("newsreader-latin-opsz-normal"), newsI = load("newsreader-latin-opsz-italic"), inst = load("instrument-sans-latin-wght-normal"), plex = load("ibm-plex-mono-latin-400-normal")
  private static func make(_ d: CTFontDescriptor?, _ size: CGFloat, _ w: CGFloat, opsz: Bool = false) -> Font {
    guard let d else { return .system(size: size) }
    var v: [Int: CGFloat] = [0x77676874: w]; if opsz { v[0x6F70737A] = min(72, max(6, size)) }
    return Font(CTFontCreateWithFontDescriptor(CTFontDescriptorCreateCopyWithAttributes(d, [kCTFontVariationAttribute: v] as CFDictionary), size, nil))
  }
  static func serif(_ s: CGFloat, _ w: CGFloat = 400, italic: Bool = false) -> Font { make(italic ? newsI : news, s, w, opsz: true) }
  static func ui(_ s: CGFloat, _ w: CGFloat = 400) -> Font { make(inst, s, w) }
  static func mono(_ s: CGFloat) -> Font { plex.map { Font(CTFontCreateWithFontDescriptor($0, s, nil)) } ?? .system(size: s, design: .monospaced) }
}
