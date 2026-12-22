import Testing

@testable import DeskCore

@MainActor private final class Items: LoginItems {
  var state = LoginState.off
  var fails = false
  var settingsOpened = 0
  func add() throws { try change(to: .on) }
  func remove() throws { try change(to: .off) }
  func openSettings() { settingsOpened += 1 }
  private func change(to new: LoginState) throws {
    if fails { throw TestError(what: "refused") }
    state = new
  }
}

@MainActor @Suite struct LoginSwitchTests {
  private let items = Items()
  private var login: LoginSwitch { LoginSwitch(items) }

  @Test func `is off until you turn it on, and off again with the next press`() {
    #expect(!login.isOn)
    login.press()
    #expect(login.isOn)
    login.press()
    #expect(!login.isOn)
    #expect(items.settingsOpened == 0)
  }

  @Test func `shows what macOS says now, not what was pressed`() {
    login.press()
    items.state = .off
    #expect(!login.isOn)
  }

  @Test func `opens System Settings where only you can allow it`() {
    items.state = .refused
    #expect(login.title.contains("System Settings"))
    #expect(!login.isOn)
    login.press()
    #expect(items.state == .refused)
    #expect(items.settingsOpened == 1)
  }

  @Test func `a change that fails opens System Settings instead of doing nothing`() {
    items.fails = true
    login.press()
    #expect(!login.isOn)
    #expect(items.settingsOpened == 1)
  }

  @Test(arguments: [LoginState.on, .refused])
  func `leaves no entry behind when the app is deleted`(state: LoginState) throws {
    items.state = state
    try login.forget()
    #expect(items.state == .off)
    items.fails = true
    try login.forget()  // Nothing to do, so nothing can fail.
  }
}
