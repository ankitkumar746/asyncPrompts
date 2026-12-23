import Testing

@testable import DeskCore

@Suite struct WindowKeyTests {
  private static let moving: [WindowKey.Key] = [
    .up, .down, .left, .right, .pageUp, .pageDown,
  ]

  private func key(
    _ key: WindowKey.Key, in arrangement: Arrangement, command: Bool = false,
    isRepeat: Bool = false, typing: Bool = false, composing: Bool = false, isBig: Bool = false
  ) -> WindowKey {
    WindowKey(
      key, in: arrangement, isBig: isBig, command: command, isRepeat: isRepeat, typing: typing,
      composing: composing)
  }

  @Test(arguments: [Arrangement.stack, .all, .working, .resolved])
  func `Escape makes a big card small again, and nothing turns it away`(in cards: Arrangement) {
    #expect(key(.escape, in: cards, isBig: true) == .shrink)
    #expect(key(.escape, in: cards, typing: true, isBig: true) == .shrink)
    #expect(key(.escape, in: cards, isRepeat: true, isBig: true) == .ignored)
    #expect(key(.up, in: cards, isBig: true) == .scroll(.lineUp))
    #expect(key(.down, in: cards, isBig: true) == .scroll(.lineDown))
    #expect(key(.pageDown, in: cards, isBig: true) == .scroll(.pageDown))
    for pressed: WindowKey.Key in [.left, .right, .slash] {
      #expect(key(pressed, in: cards, isBig: true) == .ignored)
    }
  }

  @Test(arguments: [Arrangement.stack, .all])
  func `a big card is answered with the same keys`(in cards: Arrangement) {
    #expect(key(.digit(2), in: cards, isBig: true) == .pick(2))
    #expect(key(.enter, in: cards, command: true, typing: true, isBig: true) == .send)
    #expect(key(.enter, in: cards, typing: true, isBig: true) == .newLine)
    #expect(key(.left, in: cards, typing: true, isBig: true) == .passedOn)
  }

  @Test(arguments: [Arrangement.stack, .all])
  func `Return writes a new line and only Command+Return sends, once`(in cards: Arrangement) {
    #expect(key(.enter, in: cards, typing: true) == .newLine)
    #expect(key(.enter, in: cards) == .passedOn)
    #expect(key(.enter, in: cards, command: true, typing: true) == .send)
    #expect(key(.enter, in: cards, command: true) == .send)
    #expect(key(.enter, in: cards, command: true, isRepeat: true, typing: true) == .ignored)
  }

  @Test(arguments: [Arrangement.working, .resolved])
  func `Escape leads back from a list behind an icon, which else is like all cards`(
    in cards: Arrangement
  ) {
    #expect(key(.escape, in: cards) == .back)
    #expect(key(.escape, in: cards, typing: true) == .back)
    #expect(key(.escape, in: cards, isRepeat: true) == .ignored)  // else it closes the window too
    for pressed in Self.moving + [.enter, .digit(1)] {
      #expect(key(pressed, in: cards) == key(pressed, in: .all))
    }
  }

  @Test(arguments: [Arrangement.stack, .all, .resolved])
  func `Command+R asks for the cards again, once, also while you type`(in cards: Arrangement) {
    #expect(key(.r, in: cards, command: true) == .reload)
    #expect(key(.r, in: cards, command: true, typing: true) == .reload)
    #expect(key(.r, in: cards, command: true, isRepeat: true) == .ignored)
    #expect(key(.r, in: cards) == .passedOn)
    #expect(key(.r, in: cards, typing: true) == .passedOn)
    #expect(key(.r, in: cards, command: true, composing: true) == .passedOn)
  }

  @Test(arguments: [Arrangement.stack, .all])
  func `letters that are still being chosen keep every key`(in cards: Arrangement) {
    for pressed in Self.moving + [.enter, .escape, .digit(1)] {
      #expect(key(pressed, in: cards, command: true, typing: true, composing: true) == .passedOn)
    }
  }

  @Test(arguments: [Arrangement.stack, .all])
  func `Escape closes; in a text every other key is for the text`(in cards: Arrangement) {
    #expect(key(.escape, in: cards) == .close)
    #expect(key(.escape, in: cards, typing: true) == .close)
    for pressed in Self.moving + [.digit(1), .other] {
      #expect(key(pressed, in: cards, typing: true) == .passedOn)
    }
    #expect(key(.other, in: cards) == .passedOn)
  }

  @Test func `in the list, arrows and page keys scroll it`() {
    let scrolls: [(WindowKey.Key, WindowKey.Scroll)] = [
      (.up, .lineUp), (.down, .lineDown), (.pageUp, .pageUp), (.pageDown, .pageDown),
    ]
    for (pressed, scroll) in scrolls {
      #expect(key(pressed, in: .all, isRepeat: true) == .scroll(scroll))
    }
    #expect(key(.left, in: .all) == .ignored)
    #expect(key(.right, in: .all) == .ignored)
    #expect(key(.digit(1), in: .all) == .passedOn)
  }

  @Test func `in the stack, arrows flip and page keys scroll the front card`() {
    for next in [WindowKey.Key.down, .right] { #expect(key(next, in: .stack) == .flip(next: true)) }
    for last in [WindowKey.Key.up, .left] { #expect(key(last, in: .stack) == .flip(next: false)) }
    #expect(key(.pageDown, in: .stack) == .scroll(.pageDown))
    #expect(key(.pageUp, in: .stack) == .scroll(.pageUp))
  }

  @Test func `in the stack, a digit picks an option, once`() {
    #expect(key(.digit(2), in: .stack) == .pick(2))
    #expect(key(.digit(2), in: .stack, isRepeat: true) == .ignored)
    #expect(key(.digit(2), in: .stack, command: true) == .passedOn)
    #expect(key(.digit(0), in: .stack) == .passedOn)
  }

  @Test(arguments: [Arrangement.stack, .all, .working, .resolved])
  func `a slash opens the message bar, but not while you type one`(in cards: Arrangement) {
    #expect(key(.slash, in: cards) == .message)
    #expect(key(.slash, in: cards, isRepeat: true) == .ignored)
    #expect(key(.slash, in: cards, typing: true) == .passedOn)
    #expect(key(.slash, in: cards, command: true) == .passedOn)
  }
}

@Suite struct MessageKeyTests {
  private func key(
    _ key: WindowKey.Key, command: Bool = false, isRepeat: Bool = false, composing: Bool = false,
    isEmpty: Bool = true, showsMessages: Bool = false
  ) -> MessageKey {
    MessageKey(
      key, command: command, isRepeat: isRepeat, composing: composing, isEmpty: isEmpty,
      showsMessages: showsMessages)
  }

  @Test func `Command+Return sends, once; Return writes a new line`() {
    #expect(key(.enter, command: true, isEmpty: false) == .send)
    #expect(key(.enter, command: true, isRepeat: true, isEmpty: false) == .ignored)
    #expect(key(.enter, isEmpty: false) == .newLine)
  }

  @Test func `Escape goes back to the card, once, whatever is open`() {
    #expect(key(.escape, isEmpty: false) == .close)
    #expect(key(.escape, showsMessages: true) == .close)
    #expect(key(.escape, isRepeat: true) == .ignored)
  }

  @Test func `the arrows open and close your messages, but move in a text`() {
    #expect(key(.up) == .show(true))
    #expect(key(.down, showsMessages: true) == .show(false))
    #expect(key(.up, showsMessages: true) == .passedOn)
    #expect(key(.down) == .passedOn)
    #expect(key(.up, isEmpty: false) == .passedOn)
    #expect(key(.down, isEmpty: false, showsMessages: true) == .passedOn)
  }

  @Test func `every other key is for the text, and all of them while letters are being chosen`() {
    for pressed: WindowKey.Key in [.slash, .digit(1), .left, .r, .other] {
      #expect(key(pressed) == .passedOn)
    }
    for pressed: WindowKey.Key in [.escape, .enter, .up] {
      #expect(key(pressed, command: true, composing: true) == .passedOn)
    }
  }
}
