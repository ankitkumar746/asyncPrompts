import CoreGraphics

/// Where a card lies in the stack. The ones behind show one line or only an edge.
public struct Slot: Equatable, Sendable {
  public enum Role: Sendable { case front, line, edge }
  public var item: Item
  public var role: Role
  /// Above the front card's top edge, so never more than 0.
  public var y: CGFloat
  public var scale: CGFloat
  /// The front card lies on top.
  public var z: Double
}

/// The order of one project's cards in the stack. It starts as the project's
/// own order; from then on only you turn it.
public struct Stack: Equatable, Sendable {
  /// The front card first, also those a filter hides now.
  public private(set) var ids: [String] = []

  public init() {}

  /// Takes in which cards wait for the human now. Cards that don't any more
  /// leave, except for the ones in `kept`. `shown`: those a filter lets through.
  public mutating func sync(
    needs: [Item], keeping kept: Set<String> = [], among shown: Set<String>? = nil
  ) {
    guard !ids.isEmpty else {
      ids = needs.map(\.id)
      return
    }
    let stay = kept.union(needs.map(\.id))
    ids.removeAll { !stay.contains($0) }
    let new = needs.filter { !ids.contains($0.id) }
    // An answer to what you wrote is worth seeing soon, but not before the card
    // you are reading.
    let front = ids.firstIndex { shown?.contains($0) ?? true }
    ids.insert(contentsOf: new.filter(\.isNewFromClaude).map(\.id), at: front.map { $0 + 1 } ?? 0)
    ids += new.filter { !$0.isNewFromClaude }.map(\.id)
  }

  /// Down: the next card comes forward and the front one goes last. Up: the last
  /// one comes forward. Cards that aren't `shown` keep their places.
  public mutating func flip(next: Bool, among shown: Set<String>? = nil) {
    let places = ids.indices.filter { shown?.contains(ids[$0]) ?? true }
    guard places.count > 1 else { return }
    let cards = places.map { ids[$0] }
    let turned =
      next ? cards.dropFirst() + cards.prefix(1) : cards.suffix(1) + cards.dropLast()
    for (place, card) in zip(places, turned) { ids[place] = card }
  }

  /// Puts a card in front.
  public mutating func bring(_ id: String) {
    guard let place = ids.firstIndex(of: id) else { return }
    ids.insert(ids.remove(at: place), at: 0)
  }

  /// How the given cards lie: P1 cards and replies from Claude show their line,
  /// up to four; of the others three edges. Cards not given take no room.
  public func slots(_ items: [Item]) -> [Slot] {
    let byId = Dictionary(items.map { ($0.id, $0) }) { first, _ in first }
    var slots: [Slot] = []
    var y: CGFloat = 0
    var (lines, edges) = (0, 0)
    for item in ids.compactMap({ byId[$0] }) {
      var role = Slot.Role.front
      if !slots.isEmpty {
        let hasLine = (item.shownPriority == 1 || item.isNewFromClaude) && lines < 4
        if !hasLine && edges == 3 { continue }
        role = hasLine ? .line : .edge
        if hasLine { lines += 1 } else { edges += 1 }
        y -= hasLine ? 25 : 7
      }
      let depth = slots.count
      slots.append(
        Slot(
          item: item, role: role, y: y, scale: 1 - 0.018 * CGFloat(depth),
          z: 100 - Double(depth)))
    }
    return slots
  }
}
