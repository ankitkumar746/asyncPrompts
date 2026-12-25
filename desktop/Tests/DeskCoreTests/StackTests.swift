import CoreGraphics
import Testing

@testable import DeskCore

@MainActor @Suite struct StackTests {
  /// Cards named by the letters, as they wait in the project: nobody has
  /// answered them, and they have no priority.
  private func cards(_ letters: String) throws -> [Item] {
    try letters.map { try TestDesk.fresh("\($0)") }
  }
  private func stack(_ letters: String) throws -> Stack {
    var stack = Stack()
    stack.sync(needs: try cards(letters))
    return stack
  }
  private func reply(_ id: String) throws -> Item { try TestDesk.card(id) }
  private func letters(_ stack: Stack) -> String { stack.ids.joined() }

  @Test func `cards lie as they wait in the project`() throws {
    #expect(letters(try stack("bac")) == "bac")
  }

  @Test func `down: next comes forward, front goes last; up is its exact opposite`() throws {
    var stack = try stack("abcd")
    stack.flip(next: true)
    #expect(letters(stack) == "bcda")
    stack.flip(next: false)
    #expect(letters(stack) == "abcd")
    stack.flip(next: false)
    #expect(letters(stack) == "dabc")
  }

  @Test func `one card, or none, has nowhere to go`() throws {
    for names in ["", "a"] {
      var stack = try stack(names)
      stack.flip(next: true)
      stack.flip(next: false)
      #expect(letters(stack) == names)
    }
  }

  @Test func `the front card leaves while open: the next one is front`() throws {
    var stack = try stack("abc")
    stack.sync(needs: try cards("bc"))
    #expect(letters(stack) == "bc")
  }

  @Test func `a card that is kept stays in its place, though it waits no more`() throws {
    var stack = try stack("abc")
    stack.sync(needs: try cards("bc"), keeping: ["a", "never seen"])
    #expect(letters(stack) == "abc")
    stack.sync(needs: try cards("bc"))
    #expect(letters(stack) == "bc")
  }

  @Test func `a new card never changes the front card, and your order stays`() throws {
    var stack = try stack("abc")
    stack.flip(next: true)
    stack.sync(needs: try cards("xabcy"))
    #expect(letters(stack) == "bcaxy")
  }

  @Test func `a reply from Claude is second, or front when the stack is empty`() throws {
    var stack = try stack("abc")
    stack.sync(needs: try cards("bc"))
    stack.sync(needs: [try reply("a")] + (try cards("bcx")))
    #expect(letters(stack) == "bacx")

    stack.sync(needs: [])
    stack.sync(needs: [try reply("a")])
    #expect(letters(stack) == "a")
  }

  @Test func `with a filter on, second means behind the front card you see`() throws {
    var stack = try stack("XaYb")
    stack.sync(needs: try cards("XaYb") + [try reply("r")], among: ["a", "b", "r"])
    #expect(letters(stack) == "XarYb")
  }

  @Test func `a reply on a card that still waits moves nothing`() throws {
    var stack = try stack("abc")
    stack.sync(needs: try cards("ab") + [try reply("c")])
    #expect(letters(stack) == "abc")
  }

  @Test func `flipping with a filter on keeps the hidden cards' places`() throws {
    var stack = try stack("aXbYc")
    stack.flip(next: true, among: ["a", "b", "c"])
    #expect(letters(stack) == "bXcYa")
    stack.flip(next: false, among: ["a", "b", "c"])
    #expect(letters(stack) == "aXbYc")
    stack.flip(next: true, among: ["b"])
    #expect(letters(stack) == "aXbYc")
  }

  @Test func `a card you press comes forward, the others keep their order`() throws {
    var stack = try stack("abcd")
    stack.bring("c")
    #expect(letters(stack) == "cabd")
    stack.bring("gone")
    #expect(letters(stack) == "cabd")
  }

  // MARK: how they lie

  private func slots(_ levels: [Int]) throws -> [Slot] {
    let items = try levels.enumerated().map { index, level in
      try TestDesk.fresh("\(index)") { $0.humanPriority = level }
    }
    var stack = Stack()
    stack.sync(needs: items)
    return stack.slots(items)
  }

  @Test func `seven cards, five of them P1: the front, four lines, then edges`() throws {
    let slots = try slots([1, 1, 1, 1, 1, 2, 3])
    #expect(slots.map(\.role) == [.front, .line, .line, .line, .line, .edge, .edge])
    #expect(slots.map(\.y) == [0, -25, -50, -75, -100, -107, -114])
    #expect(slots.map(\.item.id) == ["0", "1", "2", "3", "4", "5", "6"])
  }

  @Test func `no more than four lines and three edges, whatever waits`() throws {
    let slots = try slots([2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1])
    #expect(slots.map(\.role) == [.front, .edge, .edge, .edge, .line, .line, .line, .line])
    // The fifth edge has no room, but the lines after it do.
    #expect(slots.map(\.item.id) == ["0", "1", "2", "3", "5", "6", "7", "8"])
  }

  @Test func `each card behind is a little smaller, and lies lower`() throws {
    let slots = try slots([3, 3, 1])
    #expect(slots[0].scale == 1)
    #expect(abs(slots[1].scale - 0.982) < 0.0001)
    #expect(abs(slots[2].scale - 0.964) < 0.0001)
    #expect(slots[0].z > slots[1].z && slots[1].z > slots[2].z)
  }

  @Test func `a reply from Claude shows its line whatever its priority`() throws {
    let items = try cards("a") + [try reply("b")]
    var stack = Stack()
    stack.sync(needs: items)
    #expect(stack.slots(items).map(\.role) == [.front, .line])
  }

  @Test func `cards that aren't given, such as filtered ones, take no slot`() throws {
    let items = try cards("abc")
    var stack = Stack()
    stack.sync(needs: items)
    #expect(stack.slots([items[1], items[2]]).map(\.item.id) == ["b", "c"])
    #expect(stack.slots([]).isEmpty)
  }
}
