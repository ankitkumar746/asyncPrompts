import DeskCore
import ServiceManagement

/// The Mac's own list, in System Settings > General > Login Items.
struct MacLoginItems: LoginItems {
  private var app: SMAppService { .mainApp }
  var state: LoginState {
    switch app.status {
    case .enabled: .on
    case .requiresApproval: .refused
    default: .off  // `notFound` too: so it is before the first time.
    }
  }
  func add() throws { try app.register() }
  func remove() throws { try app.unregister() }
  func openSettings() { SMAppService.openSystemSettingsLoginItems() }
}

/// For the app's own check: nothing on this Mac changes.
final class PretendLoginItems: LoginItems {
  private(set) var state = LoginState.off
  func add() { state = .on }
  func remove() { state = .off }
  func openSettings() {}
}
