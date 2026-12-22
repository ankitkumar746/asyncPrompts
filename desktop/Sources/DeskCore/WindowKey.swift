/// How the window shows the cards.
public enum Arrangement: String, Sendable {
  /// Those that wait for you, one in front of the others.
  case stack
  /// Every card, in a list.
  case all
  /// Only those Claude works on, or the closed ones: the lists behind the icons.
  case working, resolved

  /// What the window opens as again; the other two are only looked into.
  public var isHome: Bool { self == .stack || self == .all }
}

/// What a key press does in the cards' window.
public enum WindowKey: Equatable, Sendable {
  public enum Scroll: Sendable { case lineUp, lineDown, pageUp, pageDown }
  public enum Key: Equatable, Sendable {
    case escape, enter, up, down, left, right, pageUp, pageDown, r, other
    case digit(Int)
  }

  case close
  /// From a list behind an icon to the cards before it.
  case back
  /// Asks the hub for the cards again.
  case reload
  /// Sends the card in use.
  case send
  case newLine
  /// Moves the list, or the text of the front card.
  case scroll(Scroll)
  /// Brings the next card of the stack forward, or the last one.
  case flip(next: Bool)
  /// Picks the front card's option with this number, or takes the pick away.
  case pick(Int)
  /// Does nothing, and nobody else gets it.
  case ignored
  /// For the field, button or menu it was meant for.
  case passedOn

  /// `composing`: a text field holds letters that aren't chosen yet, as when
  /// writing Japanese. Keys then belong to that.
  public init(
    _ key: Key, in arrangement: Arrangement, command: Bool, isRepeat: Bool, typing: Bool,
    composing: Bool
  ) {
    if composing {
      self = .passedOn
      return
    }
    switch key {
    // Held down, it would go back and then close the window.
    case .escape where isRepeat: self = .ignored
    case .escape: self = arrangement.isHome ? .close : .back
    case .r where command: self = isRepeat ? .ignored : .reload
    // Held down, it would send whatever is typed next.
    case .enter where command: self = isRepeat ? .ignored : .send
    case .enter: self = typing ? .newLine : .passedOn
    case _ where typing: self = .passedOn
    case .pageUp: self = .scroll(.pageUp)
    case .pageDown: self = .scroll(.pageDown)
    case .up: self = arrangement == .stack ? .flip(next: false) : .scroll(.lineUp)
    case .down: self = arrangement == .stack ? .flip(next: true) : .scroll(.lineDown)
    case .left: self = arrangement == .stack ? .flip(next: false) : .ignored
    case .right: self = arrangement == .stack ? .flip(next: true) : .ignored
    case .digit(let number) where number > 0 && !command && arrangement == .stack:
      // Held down, it would pick and unpick.
      self = isRepeat ? .ignored : .pick(number)
    case .digit, .r, .other: self = .passedOn
    }
  }
}
