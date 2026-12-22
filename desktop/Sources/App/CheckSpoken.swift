import AppKit

/// For `CheckRun`: what VoiceOver finds in the window, asked from inside the app.
enum Spoken {
  /// SwiftUI describes its views only once somebody listens, and a moment later.
  static func listen() {
    let set = NSSelectorFromString("accessibilitySetValue:forAttribute:")
    NSApp.perform(set, with: true, with: "AXEnhancedUserInterface")
  }

  /// What it reads out, in order.
  static func all(in view: NSView?) -> String {
    nodes(in: view).compactMap(words)
      .filter { !$0.isEmpty }.joined(separator: " | ")
  }

  /// Does what VoiceOver does when you choose an action with this name.
  static func act(_ name: String, in view: NSView?) -> Bool {
    let actions = nodes(in: view).flatMap { $0.accessibilityCustomActions?() ?? [] }
    return actions.first { $0.name == name }?.handler?() ?? false
  }

  /// A button has a label; a plain text has itself as its value.
  private static func words(of node: AnyObject) -> String? {
    let label: String? = node.accessibilityLabel?() ?? nil
    // Asked by name, as several protocols have their own kind of value.
    let value = node.perform?(NSSelectorFromString("accessibilityValue"))?.takeUnretainedValue()
    return label ?? value as? String
  }

  /// SwiftUI's own nodes answer to these names without saying that they do.
  private static func nodes(in root: AnyObject?) -> [AnyObject] {
    guard let root else { return [] }
    let children: [Any] = (root.accessibilityChildren?() ?? nil) ?? []
    return [root] + children.flatMap { nodes(in: $0 as AnyObject) }
  }
}
