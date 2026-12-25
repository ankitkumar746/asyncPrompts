import CoreGraphics
import Foundation
import Testing

@testable import DeskCore

// MARK: - Parsing once

@MainActor @Test func `a text is parsed once, however often it is drawn`() {
  var parsed: [String] = []
  let once = ParsedOnce {
    parsed.append($0)
    return MarkdownBlocks.parse($0)
  }
  for source in ["a", "a", "# b", "# b", "a"] {
    #expect(once.blocks(of: source) == MarkdownBlocks.parse(source))
  }
  #expect(parsed == ["a", "# b", "a"])
}

@MainActor @Test func `a card and its picture read a text together, but don't keep it`() {
  var parsed: [String] = []
  func reader() -> ParsedOnce {
    ParsedOnce {
      parsed.append($0)
      return MarkdownBlocks.parse($0)
    }
  }
  let texts = SharedTexts()
  func read() { _ = reader().blocks(of: "a", sharing: texts) }
  read()
  read()
  #expect(parsed.count == 2)
  texts.begin()
  read()
  read()
  #expect(parsed.count == 3)
  texts.end()
  read()
  #expect(parsed.count == 4)
}

// MARK: - Links in a text

@Test func `a text is cut where a link starts and ends, and its other styling stays`() {
  let blocks = MarkdownBlocks.parse("See **the** [*big* guide](https://a.com/x) [or](https://b.com) not")
  guard case .text(let text) = blocks.first else { Issue.record("expected text"); return }
  let parts = text.linkParts
  #expect(parts.map { String($0.text.characters) } == ["See the ", "big guide", " ", "or", " not"])
  #expect(parts.map { $0.link?.host } == [nil, "a.com", nil, "b.com", nil])
  #expect(parts.reduce(AttributedString()) { $0 + $1.text } == text)
}

@Test func `what is spoken names the host after a link's words`() {
  let blocks = MarkdownBlocks.parse("Read [apple.com](https://evil.com/apple.com) first")
  guard case .text(let text) = blocks.first else { Issue.record("expected text"); return }
  #expect(text.linkParts.map(\.spoken).joined() == "Read apple.com (link to evil.com) first")
}

// MARK: - Code

/// The coloured parts, as "kind:words".
private func parts(_ code: String) -> [String] {
  CodeParts.find(in: code).map { "\($0.kind):\(code[$0.range])" }
}

@Test func `keywords, texts and comments are told apart`() {
  #expect(
    parts("const a = 'x'; // if \"b\"\nreturn \"let\"")
      == ["keyword:const", "text:'x'", "comment:// if \"b\"", "keyword:return", "text:\"let\""])
}

@Test func `a keyword inside a longer word is none`() {
  #expect(parts("letter outlet let_ le\u{0301}t format") == [])
}

@Test func `an address is not a comment, and a quote without its end is no text`() {
  #expect(parts("curl https://a.com/x") == [])
  #expect(parts("it's\n'a' b") == ["text:'a'"])
}

@Test func `code that would take much memory in colour gets none`() {
  let line = "const a = await load('users');"
  func code(_ lines: Int, _ line: String) -> String {
    Array(repeating: line, count: lines).joined(separator: "\n")
  }
  #expect(!CodeParts.find(in: code(60, line)).isEmpty)
  #expect(CodeParts.find(in: code(400, line)).isEmpty)
  // One long line makes the whole block wide.
  #expect(CodeParts.find(in: code(60, line) + "\n" + String(repeating: "let ", count: 100)).isEmpty)
}

@Test func `twenty thousand signs of code are looked through quickly`() {
  for unit in ["'", "/", "let ", "'a' "] {
    let code = String(repeating: unit, count: 20_000 / unit.count)
    let took = workTime { _ = CodeParts.find(in: code, most: .max) }
    #expect(took < .milliseconds(300), "\(unit) took \(took)")
  }
}

// MARK: - Tables

@Test func `columns are as wide as their words when there is room`() {
  #expect(TableWidths.fit([100, 50], into: 500, gap: 20) == [100, 50])
  #expect(TableWidths.fit([100, 50], into: 170, gap: 20) == [100, 50])
}

@Test func `without room the wide columns give way, and narrow ones don't`() {
  #expect(TableWidths.fit([100, 560, 360], into: 640, gap: 20) == [100, 280, 220])
}

@Test func `a column never gets narrower than it can be read`() {
  #expect(TableWidths.fit([900, 50, 900], into: 100, gap: 20) == [160, 50, 160])
  #expect(TableWidths.fit([900, 50], into: nil, gap: 20) == [160, 50])
  #expect(TableWidths.fit([], into: 100, gap: 20) == [])
}

/// A table in which every cell says where it is.
private func table(rows: Int, columns: Int) -> [[AttributedString]] {
  (0..<rows).map { row in (0..<columns).map { AttributedString("\(row).\($0)") } }
}

@Test(arguments: [(1, 1), (66, 3), (10, 20), (200, 1)])
func `a table of up to 200 cells is drawn whole`(rows: Int, columns: Int) {
  let all = table(rows: rows, columns: columns)
  let part = TablePart(of: all)
  #expect(part.rows == all)
  #expect(part.missing == nil)
}

@Test(arguments: [
  (67, 3, 66, 3, "This table has 1 more row."),
  (270, 3, 66, 3, "This table has 204 more rows."),
  (2, 21, 2, 20, "This table has 1 more column."),
  (10, 30, 10, 20, "This table has 10 more columns."),
  (41, 30, 10, 20, "This table has 31 more rows and 10 more columns."),
  (3, 5000, 3, 20, "This table has 4980 more columns."),
])
func `of a larger table whole rows are drawn, and it says what is missing`(
  rows: Int, columns: Int, drawnRows: Int, drawnColumns: Int, words: String
) {
  let part = TablePart(of: table(rows: rows, columns: columns))
  #expect(part.rows == table(rows: drawnRows, columns: drawnColumns))
  #expect(part.missing == words)
}

@Test func `a table without cells has nothing missing`() {
  #expect(TablePart(of: []).missing == nil)
  #expect(TablePart(of: [[], []]).missing == nil)
}

// MARK: - The box beside a link

@Test func `the box is under the link, or over it where there is no room`() {
  let window = CGSize(width: 800, height: 600)
  let box = CGSize(width: 300, height: 60)
  func place(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
    BoxPlace.origin(of: box, beside: CGRect(x: x, y: y, width: 80, height: 20), in: window, gap: 6)
  }
  #expect(place(100, 100) == CGPoint(x: 100, y: 126))
  #expect(place(100, 560) == CGPoint(x: 100, y: 494))
  // Never outside at the sides.
  #expect(place(700, 100) == CGPoint(x: 500, y: 126))
  #expect(place(-30, 100) == CGPoint(x: 0, y: 126))
}

@Test func `a box that fits nowhere is under the link, from the left`() {
  let place = BoxPlace.origin(
    of: CGSize(width: 300, height: 60), beside: CGRect(x: 50, y: 5, width: 80, height: 20),
    in: CGSize(width: 200, height: 30), gap: 6)
  #expect(place == CGPoint(x: 0, y: 31))
}
