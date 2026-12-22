import Foundation
import Testing

@testable import DeskCore

@Suite struct FillingTests {
  private func words(_ count: Int) -> Block {
    .text(AttributedString(String(repeating: "word ", count: count)))
  }

  @Test func `a short text is there as a whole`() {
    let blocks: [Block] = [.heading(level: 1, text: "Title"), words(20), .rule]
    #expect(blocks.filling(600) == blocks)
  }

  @Test func `of a long text only what can be seen, and a little more`() {
    let blocks = Array(repeating: words(80), count: 60)
    let seen = blocks.filling(600)
    #expect(seen == Array(blocks.prefix(seen.count)))
    // 400 letters are three lines or more of about 24 points.
    #expect((8...20).contains(seen.count))
  }

  @Test func `one very long paragraph is cut`() throws {
    let seen = [words(4000), words(1)].filling(600)
    #expect(seen.count == 1)
    guard case .text(let text) = try #require(seen.first) else {
      Issue.record("no text")
      return
    }
    #expect((3000...8000).contains(text.characters.count))
  }

  @Test func `code is cut by its lines, and as colourful as the whole`() throws {
    func cut(_ lines: Int) throws -> (text: String, hasColours: Bool) {
      let code = (1...lines).map { "let line = \"\($0)\" // and some more of it" }
      let whole = Block.code(text: code.joined(separator: "\n"), language: "swift")
      guard case .code(let text, "swift", let hasColours) = try #require([whole].filling(600).first)
      else { throw CancellationError() }
      return (text, hasColours && !CodeParts.find(in: text).isEmpty)
    }
    let long = try cut(500)
    #expect(long.text.hasPrefix("let line = \"1\" // and some more of it\nlet"))
    #expect((38...60).contains(long.text.split(separator: "\n").count))
    // The card draws no colours in so much code.
    #expect(!long.hasColours)
    #expect(try cut(60).hasColours)
  }

  /// Its columns are as wide as the widest cells, wherever those are.
  @Test func `a table is there as a whole, and counts only the rows that are drawn`() {
    let rows = (1...500).map { [AttributedString("\($0)"), AttributedString("b")] }
    let table = Block.table(rows: Array(rows.prefix(60)))
    #expect([table].filling(200) == [table])
    let wide = Block.table(rows: rows.map { Array(repeating: $0[0], count: 20) })  // draws 10
    #expect([wide, words(1)].filling(400) == [wide, words(1)])
  }

  @Test func `of many messages only as many as could be seen`() {
    #expect(Array(1...300).fillingWithMessages(600).count < 25)
    #expect(Array(1...5).fillingWithMessages(600).count == 5)
  }
}
