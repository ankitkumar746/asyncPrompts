/// What a key press does in the cards' window.
public enum WindowKey: Equatable, Sendable {
  public enum Key: Sendable { case escape, enter, arrow, other }

  case close
  /// Sends the card in use.
  case send
  case newLine
  /// Does nothing, and nobody else gets it.
  case ignored
  /// For the field, button or menu it was meant for.
  case passedOn

  /// `composing`: a text field holds letters that aren't chosen yet, as when
  /// writing Japanese. Keys then belong to that.
  public init(_ key: Key, command: Bool, isRepeat: Bool, typing: Bool, composing: Bool) {
    if composing {
      self = .passedOn
      return
    }
    switch key {
    case .escape: self = .close
    // Held down, it would send whatever is typed next.
    case .enter where command: self = isRepeat ? .ignored : .send
    case .enter: self = typing ? .newLine : .passedOn
    case .arrow: self = typing ? .passedOn : .ignored
    case .other: self = .passedOn
    }
  }
}
