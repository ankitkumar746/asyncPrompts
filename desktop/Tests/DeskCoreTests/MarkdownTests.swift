import Foundation
import Testing

@testable import DeskCore

/// The words of a piece of inline text, without styling.
private func words(_ text: AttributedString) -> String { String(text.characters) }

/// The words of every block that holds text, one entry per block.
private func allWords(_ blocks: [Block]) -> [String] {
  blocks.map { block in
    switch block {
    case .text(let t), .quote(let t), .heading(_, let t), .item(_, _, let t): words(t)
    case .code(let t, _, _): t
    case .diagram(let source): source
    case .table(let rows): rows.map { $0.map(words).joined(separator: "|") }.joined(separator: "/")
    case .rule: "---"
    }
  }
}

/// Every inline text in the blocks, to look at attributes.
private func inlineTexts(_ blocks: [Block]) -> [AttributedString] {
  blocks.flatMap { block -> [AttributedString] in
    switch block {
    case .text(let t), .quote(let t), .heading(_, let t), .item(_, _, let t): [t]
    case .table(let rows): rows.flatMap { $0 }
    default: []
    }
  }
}

private func links(in blocks: [Block]) -> [URL] {
  inlineTexts(blocks).flatMap { $0.runs.compactMap(\.link) }
}

// MARK: - Shapes of Markdown

@Test func `headings keep their level`() {
  let blocks = MarkdownBlocks.parse("# One\n\n### Three\n\nSetext\n---")
  #expect(blocks.count == 3)
  guard case .heading(let a, let one) = blocks[0], case .heading(let b, let three) = blocks[1],
    case .heading(let c, let setext) = blocks[2]
  else { Issue.record("expected three headings, got \(blocks)"); return }
  let levels: [Int] = [a, b, c]
  #expect(levels == [1, 3, 2])
  #expect([words(one), words(three), words(setext)] == ["One", "Three", "Setext"])
}

@Test func `paragraphs become separate text blocks`() {
  let blocks = MarkdownBlocks.parse("First line.\n\nSecond one.")
  #expect(allWords(blocks) == ["First line.", "Second one."])
  #expect(blocks.allSatisfy { if case .text = $0 { true } else { false } })
}

@Test func `plain words with no Markdown stay as one text block`() {
  #expect(MarkdownBlocks.parse("just words") == [.text(AttributedString("just words"))])
}

@Test func `nested lists keep marker and depth`() {
  let blocks = MarkdownBlocks.parse("- a\n  - b\n    - c\n- d\n\n1. x\n2. y\n   1. z")
  let shape = blocks.compactMap { block -> String? in
    guard case .item(let marker, let depth, let text) = block else { return nil }
    return "\(depth)\(marker)\(words(text))"
  }
  #expect(shape == ["0•a", "1•b", "2•c", "0•d", "01.x", "02.y", "11.z"])
}

@Test func `a table has its header as the first row`() {
  let blocks = MarkdownBlocks.parse("| Name | Size |\n|------|------|\n| a | 1 |\n| b | 2 |")
  #expect(allWords(blocks) == ["Name|Size/a|1/b|2"])
  guard case .table(let rows) = blocks[0] else { Issue.record("expected a table"); return }
  #expect(rows.count == 3)
}

@Test func `a table with missing cells is filled with empty cells`() {
  let blocks = MarkdownBlocks.parse("| a | b | c |\n|---|---|---|\n| 1 |\n| | 3 |")
  guard case .table(let rows) = blocks[0] else { Issue.record("expected a table"); return }
  #expect(rows.map { $0.map(words) } == [["a", "b", "c"], ["1", "", ""], ["", "3", ""]])
}

@Test func `a table with a blank header gets an empty header row, so data is not taken for a header`() {
  let blocks = MarkdownBlocks.parse("| | |\n|---|---|\n| Cost | 5 |")
  guard case .table(let rows) = blocks.first else { Issue.record("expected a table, got \(blocks)"); return }
  #expect(rows.map { $0.map(words) } == [["", ""], ["Cost", "5"]])
}

@Test func `two tables in a row stay two tables`() {
  let blocks = MarkdownBlocks.parse("| a |\n|---|\n| 1 |\n\ntext\n\n| b |\n|---|\n| 2 |")
  #expect(allWords(blocks) == ["a/1", "text", "b/2"])
}

@Test func `quotes keep their words`() {
  let blocks = MarkdownBlocks.parse("> wise words\n\nafter")
  #expect(allWords(blocks) == ["wise words", "after"])
  guard case .quote = blocks[0] else { Issue.record("expected a quote"); return }
}

@Test func `code keeps its language and its indentation`() {
  let blocks = MarkdownBlocks.parse("```swift\nfunc f() {\n    run()\n}\n```\n\n```\nplain\n```")
  #expect(
    blocks == [
      .code(text: "func f() {\n    run()\n}", language: "swift"),
      .code(text: "plain", language: nil),
    ])
}

@Test func `a rule between paragraphs is a rule`() {
  let blocks = MarkdownBlocks.parse("a\n\n---\n\nb")
  #expect(blocks.count == 3)
  #expect(blocks[1] == .rule)
}

@Test func `bold, italic, code and strikethrough are kept for the view to style`() {
  let blocks = MarkdownBlocks.parse("**b** *i* `c` ~~s~~")
  let found = inlineTexts(blocks).flatMap { $0.runs.compactMap(\.inlinePresentationIntent) }
  #expect(found.contains(.stronglyEmphasized))
  #expect(found.contains(.emphasized))
  #expect(found.contains(.code))
  #expect(found.contains(.strikethrough))
}

// MARK: - Diagrams

@Test(arguments: ["mermaid", "Mermaid", "MERMAID", "mErMaId"])
func `mermaid code becomes a diagram, not code`(language: String) {
  let blocks = MarkdownBlocks.parse("```\(language)\ngraph TD\n  A --> B\n```")
  #expect(blocks == [.diagram("graph TD\n  A --> B")])
}

@Test func `other languages stay as code`() {
  #expect(MarkdownBlocks.parse("```mermaidish\nx\n```") == [.code(text: "x", language: "mermaidish")])
}

// MARK: - Untrusted links

@Test(arguments: [
  "http://example.com/a", "https://example.com/a?b=1", "HTTPS://Example.com/x",
])
func `web links keep their link`(address: String) {
  let blocks = MarkdownBlocks.parse("see [the page](\(address)) now")
  #expect(allWords(blocks) == ["see the page now"])
  #expect(links(in: blocks).count == 1)
}

@Test(arguments: [
  "file:///etc/passwd",
  "javascript:alert(1)",
  "x-apple.systempreferences:com.apple.preference.security",
  "mailto:me@example.com",
  "/relative/path",
  "relative.html",
  "ftp://example.com/f",
  "tel:+15551234",
  "data:text/html;base64,PGI+",
  "https:///nohost",
  "http://%00evil",
  "http://%20/",
  "https://apple.com@evil.com/",
  "https://user:secret@evil.com/",
  "http://a%E2%80%AEb.com",
  "http://a%E2%80%8Bb.com/",
  "http://a%C2%ADb.com/",
])
func `only http and https links can be opened`(address: String) {
  let blocks = MarkdownBlocks.parse("see [the page](\(address)) now")
  #expect(allWords(blocks) == ["see the page now"])
  #expect(links(in: blocks).isEmpty)
}

@Test func `a link title is not kept as a description`() {
  let blocks = MarkdownBlocks.parse("[x](https://x.example \"agent-written words\")")
  #expect(links(in: blocks).count == 1)
  #expect(inlineTexts(blocks).allSatisfy { $0.runs.allSatisfy { $0.alternateDescription == nil } })
}

@Test func `a bare address in angle brackets follows the same rule`() {
  #expect(links(in: MarkdownBlocks.parse("<mailto:a@b.co> <https://ok.example>")).count == 1)
  #expect(links(in: MarkdownBlocks.parse("<file:///etc/hosts>")).isEmpty)
}

@Test func `a link around an image is judged by its own address`() {
  let blocks = MarkdownBlocks.parse("[![pic](https://i.example/x.png)](javascript:alert(1))")
  #expect(allWords(blocks) == ["pic"])
  #expect(links(in: blocks).isEmpty)
}

// MARK: - Images and raw HTML

@Test func `images written in Markdown are shown as their text; nothing is fetched`() {
  let blocks = MarkdownBlocks.parse("![a red box](https://img.example/x.png) and ![](file:///etc/p.png)")
  #expect(allWords(blocks) == ["a red box and file:///etc/p.png"])
  let attributed = inlineTexts(blocks)
  #expect(attributed.allSatisfy { $0.runs.allSatisfy { $0.imageURL == nil } })
  #expect(links(in: blocks).isEmpty)
}

@Test func `an image with no text shows its address as plain words`() {
  let blocks = MarkdownBlocks.parse("![](https://img.example/x.png)")
  #expect(allWords(blocks) == ["https://img.example/x.png"])
}

@Test func `an image inside a table or a list item loses its address too`() {
  let blocks = MarkdownBlocks.parse("- ![item pic](https://i.example/a.png)\n\n| h |\n|---|\n| ![cell](https://i.example/b.png) |")
  #expect(allWords(blocks) == ["item pic", "h/cell"])
  #expect(inlineTexts(blocks).allSatisfy { $0.runs.allSatisfy { $0.imageURL == nil } })
}

@Test func `raw HTML shows as plain text`() {
  let inline = MarkdownBlocks.parse("hello <b onclick=\"x()\">bold</b> there")
  #expect(allWords(inline) == ["hello <b onclick=\"x()\">bold</b> there"])
  let block = MarkdownBlocks.parse("<div>\n<script>x()</script>\n</div>")
  #expect(allWords(block) == ["<div>\n<script>x()</script>\n</div>"])
  #expect(links(in: inline + block).isEmpty)
}

// MARK: - Content that must not be lost

@Test func `a list item with two paragraphs keeps both, apart`() {
  let blocks = MarkdownBlocks.parse("- one\n\n  two\n- next")
  #expect(allWords(blocks) == ["one", "two", "next"])
  #expect(blocks[0] == .item(marker: "•", depth: 0, text: AttributedString("one")))
  #expect(blocks[1] == .item(marker: "", depth: 0, text: AttributedString("two")))
  #expect(blocks[2] == .item(marker: "•", depth: 0, text: AttributedString("next")))
}

@Test func `a quote with two paragraphs keeps both, apart`() {
  let blocks = MarkdownBlocks.parse("> first\n>\n> second")
  #expect(blocks == [.quote(AttributedString("first")), .quote(AttributedString("second"))])
}

@Test func `a nested list under a paragraph is kept`() {
  let blocks = MarkdownBlocks.parse("- parent\n\n  more\n  - child")
  #expect(allWords(blocks) == ["parent", "more", "child"])
  #expect(blocks[2] == .item(marker: "•", depth: 1, text: AttributedString("child")))
}

@Test func `code inside a list item is kept as code`() {
  let blocks = MarkdownBlocks.parse("- step\n\n  ```sh\n  make\n  ```\n- done")
  #expect(blocks.contains(.code(text: "make", language: "sh")))
  #expect(allWords(blocks).contains("step"))
  #expect(allWords(blocks).contains("done"))
}

@Test func `a single newline inside a paragraph is a line break, as on the web page`() {
  let blocks = MarkdownBlocks.parse("one\ntwo  \nthree")
  #expect(allWords(blocks) == ["one\ntwo\nthree"])
}

@Test func `a line that wraps inside link text keeps its break and its link`() {
  let wrapped = "Read [the migration\nguide](https://x.com/g) first."
  let inParagraph = MarkdownBlocks.parse(wrapped)
  #expect(allWords(inParagraph) == ["Read the migration\nguide first."])
  #expect(links(in: inParagraph).count == 1)

  let inQuote = MarkdownBlocks.parse("> Read [the migration\n> guide](https://x.com/g) first.")
  #expect(allWords(inQuote) == ["Read the migration\nguide first."])
  #expect(links(in: inQuote).count == 1)

  let inItem = MarkdownBlocks.parse("- Read [the migration\n  guide](https://x.com/g) first.")
  #expect(allWords(inItem) == ["Read the migration\nguide first."])
  #expect(links(in: inItem).count == 1)
}

@Test(arguments: [
  "- Read [the migration\nguide](https://x.com/g)",
  "- Read [the migration\n      guide](https://x.com/g)",
  "> - Read [the migration\n> guide](https://x.com/g)",
  "Read [the migration \nguide](https://x.com/g)",
  "Read [the migration  \nguide](https://x.com/g)",
  "Read [the migration\\\nguide](https://x.com/g)",
  "Read [the **migration\nguide**](https://x.com/g)",
  "Read [_the_ ~~migration~~\nguide](https://x.com/g)",
])
func `link text keeps its line break, however the line ends and the next one starts`(source: String) {
  let blocks = MarkdownBlocks.parse(source)
  #expect(allWords(blocks) == ["Read the migration\nguide"])
  #expect(links(in: blocks).count == 1)
}

@Test(arguments: [
  ("[R&amp;D\nguide &copy; me\nand you](https://x.com/g)", "R&D\nguide © me\nand you"),
  ("[`&amp;` R&D; a\nb](https://x.com/g)", "&amp; R&D; a\nb"),
  ("[2 \\* 3\n\\> 4](https://x.com/g)", "2 * 3\n> 4"),
  ("[a <b>x\ny</b>](https://x.com/g)", "a <b>x\ny</b>"),
  // In code a line break is a space, as on the web page.
  ("[`a b\nc` d\ne](https://x.com/g)", "a b c d\ne"),
  ("![R&amp;D **a\nb**](https://i.example/x.png)", "R&D a\nb"),
])
func `link and image text with signs or styling keeps its line breaks and shows no marks`(
  source: String, shown: String
) {
  #expect(allWords(MarkdownBlocks.parse(source)) == [shown])
}

@Test func `a line that wraps inside image text keeps its break`() {
  #expect(allWords(MarkdownBlocks.parse("![a\nb](https://i.example/x.png)")) == ["a\nb"])
  #expect(allWords(MarkdownBlocks.parse("> ![a\n> b](https://i.example/x.png)")) == ["a\nb"])
  #expect(allWords(MarkdownBlocks.parse("- ![a\n  b](https://i.example/x.png)")) == ["a\nb"])
}

@Test func `the text carries no source positions, titles or other leftovers`() {
  let source = "[a\nb](https://x.com \"link title\") ![c](https://i.example/x.png \"image title\")\n\n- item\n\n> quote"
  for text in inlineTexts(MarkdownBlocks.parse(source)) {
    for run in text.runs {
      #expect(run.markdownSourcePosition == nil)
      #expect(run.alternateDescription == nil)
      #expect(run.imageURL == nil)
      #expect(run.presentationIntent == nil)
      #expect(run.listItemDelimiter == nil)
    }
  }
}

// MARK: - Odd input never crashes

@Test(arguments: ["", "   ", "\n\n\n", "\t \n "])
func `empty or blank text gives no blocks`(source: String) {
  #expect(MarkdownBlocks.parse(source).isEmpty)
}

@Test func `an unclosed fence is code to the end`() {
  #expect(
    MarkdownBlocks.parse("before\n\n```swift\nlet x = 1\nstill code")
      == [.text(AttributedString("before")), .code(text: "let x = 1\nstill code", language: "swift")])
}

@Test func `a lone fence does not crash`() {
  #expect(!MarkdownBlocks.parse("```").isEmpty)
}

@Test func `a table with only a header does not crash`() {
  let blocks = MarkdownBlocks.parse("| a | b |\n|---|---|")
  #expect(allWords(blocks) == ["a|b"])
}

@Test func `a table with too many cells in a row drops the extra cells`() {
  let blocks = MarkdownBlocks.parse("| a |\n|---|\n| 1 | 2 | 3 |")
  guard case .table(let rows) = blocks.first else { Issue.record("expected a table, got \(blocks)"); return }
  #expect(rows.map { $0.map(words) } == [["a"], ["1"]])
}

// MARK: - Source that is not blank never gives an empty card

@Test(arguments: [
  "[![](https://i.example/a.png)](https://go.example)",
  "[INFO]: done",
  "[](https://x.example)",
  "```\n```",
  "```mermaid\n```",
])
func `source that gives no blocks is shown as one plain text block`(source: String) {
  #expect(MarkdownBlocks.parse(source) == [.text(AttributedString(source))])
}

@Test func `very deep quotes and lists do not crash and keep their words`() {
  let quotes = MarkdownBlocks.parse(String(repeating: "> ", count: 3000) + "deep words")
  #expect(allWords(quotes).joined().contains("deep words"))
  let lists = MarkdownBlocks.parse(
    (0..<400).map { String(repeating: "  ", count: $0) + "- level \($0)" }.joined(separator: "\n"))
  #expect(lists.count >= 1)
  #expect(allWords(lists).joined().contains("level 0"))
}

@Test func `strange characters do not crash`() {
  for source in ["\u{0}", "\u{FFFC}", "[", "![", "![]()", "[]()", "<", "**", "\\", "|", "|||\n|-|\n|", "&#0;", "🙂**🙂**"] {
    _ = MarkdownBlocks.parse(source)
  }
}

/// How long the processor worked on this. The other tests run at the same time, so a
/// clock would count their work too.
/// The fastest of five: the first one also pays for what is loaded then, and a busy
/// machine only ever adds.
func workTime(_ work: () -> Void) -> Duration {
  let times = (0..<5).map { _ in
    let start = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)
    work()
    return clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) - start
  }
  return .nanoseconds(times.min() ?? 0)
}

@Test func `twenty thousand characters parse in well under 100 ms`() {
  let paragraph = "Hello **world** and `code` with a [link](https://example.com) here.\n\n"
  let source = String(String(repeating: paragraph, count: 300).prefix(20_000))
  var blocks: [Block] = []
  let took = workTime { blocks = MarkdownBlocks.parse(source) }
  #expect(blocks.count >= 250)
  #expect(took < .milliseconds(100), "took \(took)")
}

// Foundation's own parser takes about half of this on a busy machine, so the bound is loose:
// it only has to catch work that grows faster than the text.
@Test func `twenty thousand characters of dense styling do not slow down badly`() {
  let source = String(String(repeating: "**a** *b* `c` ", count: 2000).prefix(20_000))
  let took = workTime { _ = MarkdownBlocks.parse(source) }
  #expect(took < .milliseconds(300), "took \(took)")
}
