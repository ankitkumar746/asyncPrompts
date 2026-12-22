/// What macOS says of opening this app when you log in.
public enum LoginState: Equatable, Sendable {
  case off, on
  /// Turned off in System Settings, where alone it can be allowed again.
  case refused
}

/// The Mac's login items; a stand-in in checks, which must not change yours.
@MainActor public protocol LoginItems {
  /// Asked each time: it can be changed in System Settings too.
  var state: LoginState { get }
  func add() throws
  func remove() throws
  func openSettings()
}

/// The menu's "Open when you log in".
@MainActor public struct LoginSwitch {
  private let items: any LoginItems
  public init(_ items: any LoginItems) { self.items = items }

  public var isOn: Bool { items.state == .on }
  public var title: String {
    items.state == .refused
      ? "Open when you log in: allow it in System Settings…" : "Open when you log in"
  }

  /// Where the app can't change it itself, it opens the place where you can.
  public func press() {
    do {
      switch items.state {
      case .off: try items.add()
      case .on: try items.remove()
      case .refused: items.openSettings()
      }
    } catch { items.openSettings() }
  }

  /// Before the app is deleted, so that no entry stays behind.
  public func forget() throws { if items.state != .off { try items.remove() } }
}
