import Testing

@testable import DeskCore

@Suite struct ShadeTests {
  @Test func `the button changes what you see, whatever the choice was`() {
    #expect(Shade.other(than: true) == .light)
    #expect(Shade.other(than: false) == .dark)
  }

  @Test func `the choice is kept under a name that stays the same`() {
    #expect(Shade.allCases.map(\.rawValue) == ["mac", "light", "dark"])
    #expect(Shade.allCases.map(\.title) == ["Match the Mac", "Light", "Dark"])
  }
}
