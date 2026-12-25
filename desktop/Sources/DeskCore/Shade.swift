/// Whether the cards are light or dark.
public enum Shade: String, CaseIterable, Sendable {
  /// As the Mac is, also when that changes.
  case mac, light, dark

  public var title: String {
    switch self {
    case .mac: "Match the Mac"
    case .light: "Light"
    case .dark: "Dark"
    }
  }

  /// What the button in the bar chooses: the other one of what you see now.
  public static func other(than isDark: Bool) -> Shade { isDark ? .light : .dark }
}
