import Foundation

/// A card's Markdown as plain blocks. No fonts or colours: the view adds them.
public enum Block: Equatable, Sendable {
  case text(AttributedString)
  case heading(level: Int, text: AttributedString)
  /// `depth` is 0 for a top-level list. `marker` is empty for a second paragraph in the same item.
  case item(marker: String, depth: Int, text: AttributedString)
  case quote(AttributedString)
  /// `hasColours`: false for the beginning of so much code that it gets none.
  case code(text: String, language: String?, hasColours: Bool = true)
  /// The source of a ```mermaid block.
  case diagram(String)
  /// The first row is the header. Every row has the same number of cells.
  case table(rows: [[AttributedString]])
  case rule
}

/// Reads Markdown that an AI agent wrote, so none of it is trusted: only web links stay
/// links, images are never fetched, raw HTML stays plain words.
public enum MarkdownBlocks {
  public static func parse(_ source: String) -> [Block] {
    let blocks = read(source)
    // Nothing came out of words that are there (a parse failure, an empty fence, a bare
    // `[x]: y`, an image link with no text): show them as they are, never an empty card.
    if blocks.isEmpty && !source.allSatisfy(\.isWhitespace) { return [.text(AttributedString(source))] }
    return blocks
  }

  private static func read(_ source: String) -> [Block] {
    var options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .full)
    // Needed to put back a line break that Foundation drops inside link and image text.
    options.appliesSourcePositionAttributes = true
    guard let all = try? AttributedString(markdown: source, options: options) else { return [] }
    var builder = Builder()
    for (intent, range) in all.runs[\.presentationIntent] {
      builder.add(intent?.components ?? [], safeText(all[range], source: source))
    }
    return builder.finish()
  }

  /// New words for one run, with the run's own styling.
  private struct Rewrite {
    let range: Range<AttributedString.Index>
    let words: String
    let attributes: AttributeContainer
  }

  /// The words with their styling, minus block structure, images and unsafe links.
  /// Foundation leaves out a link with no words in it (`[](address)`, or around an image
  /// with no text), so that one is missing here too.
  private static func safeText(_ slice: AttributedSubstring, source: String) -> AttributedString {
    var part = AttributedString(slice)
    // Look first, change after: never change text while walking its runs.
    var unsafeLinks: [Range<AttributedString.Index>] = []
    var rewrites: [Rewrite] = []
    for run in part.runs {
      var attributes = run.attributes
      let words = String(part[run.range].characters)
      var newWords: String?
      if let link = run.link, LinkAddress(link) == nil {
        unsafeLinks.append(run.range)
        attributes.link = nil
      }
      if run.inlinePresentationIntent?.contains(.softBreak) == true {
        newWords = "\n"  // the web page shows a single newline as a line break
      } else if let image = run.imageURL, isPlaceholder(words) {
        newWords = image.absoluteString  // no alternative text: show the address
      } else if run.link != nil || run.imageURL != nil, let start = start(of: run, in: source) {
        newWords = withLineBreaks(source[start...], matching: words)
      }
      if let newWords {
        attributes.presentationIntent = nil
        attributes.listItemDelimiter = nil
        attributes.markdownSourcePosition = nil
        attributes.alternateDescription = nil
        attributes.imageURL = nil
        rewrites.append(Rewrite(range: run.range, words: newWords, attributes: attributes))
      }
    }
    for range in unsafeLinks { part[range].link = nil }
    // Whole text at once: block structure lives in the Block, the rest must not leak.
    part.presentationIntent = nil
    part.listItemDelimiter = nil
    part.markdownSourcePosition = nil
    part.alternateDescription = nil  // a link or image title: words an agent wrote for a screen reader
    part.imageURL = nil
    return rewrites.isEmpty ? part : applying(rewrites, to: part)
  }

  /// An image without alternative text is one placeholder character, not words.
  private static func isPlaceholder(_ words: String) -> Bool {
    words.allSatisfy { $0 == "\u{FFFC}" || $0.isWhitespace }
  }

  /// Where a run begins in the source. Where Foundation says it ends can be wrong.
  private static func start(of run: AttributedString.Runs.Run, in source: String) -> String.Index? {
    guard let at = run.markdownSourcePosition else { return nil }
    let first = AttributedString.MarkdownSourcePosition(
      startLine: at.startLine, startColumn: at.startColumn,
      endLine: at.startLine, endColumn: at.startColumn)
    return Range(first, in: source)?.lowerBound
  }

  /// Foundation drops the line breaks inside link and image text: "the migration\nguide"
  /// comes as "the migrationguide". This reads the source beside those words and gives them
  /// back with the breaks. nil when there are none, or when the two don't fit together.
  private static func withLineBreaks(_ source: Substring, matching words: String) -> String? {
    var (source, left) = (source, words[...])
    var out = ""
    var hasBreak = false
    while let word = left.first {
      guard let sign = source.first else { return nil }
      if sign.isNewline {
        // The next line can start with the indent of a list and the `>` of a quote.
        source = source.drop { $0.isWhitespace || $0 == ">" }
        // In code the line break is there already, as a space.
        if word == " " { left.removeFirst() } else { hasBreak = true }
        out.append(word == " " ? " " : "\n")
      } else if sign == "&", let entity = source.prefixMatch(of: /&#?\w{1,32};/)?.output,
        !left.hasPrefix(entity)
      {
        source.removeFirst(entity.count)
        out.append(left.removeFirst())
      } else if sign == word {
        source.removeFirst()
        out.append(left.removeFirst())
      } else if sign.isWhitespace || "*_`~\\".contains(sign) {
        source.removeFirst()  // before a line break, or a styling mark
      } else {
        return nil
      }
    }
    return hasBreak ? out : nil
  }

  /// Builds the text again with some runs replaced; the rest is copied in whole stretches.
  private static func applying(_ rewrites: [Rewrite], to part: AttributedString) -> AttributedString {
    var out = AttributedString()
    var cursor = part.startIndex
    for rewrite in rewrites {
      out.append(AttributedString(part[cursor..<rewrite.range.lowerBound]))
      out.append(AttributedString(rewrite.words, attributes: rewrite.attributes))
      cursor = rewrite.range.upperBound
    }
    out.append(AttributedString(part[cursor..<part.endIndex]))
    return out
  }

  /// Collects blocks in document order. Table cells arrive one run at a time, so the
  /// table being read is held until something else begins.
  private struct Builder {
    private var blocks: [Block] = []
    private var table: PendingTable?
    /// List items already shown, so a second paragraph in one gets no marker.
    private var itemsShown: Set<Int> = []

    mutating func add(_ components: [PresentationIntent.IntentType], _ text: AttributedString) {
      if let cell = TableCell(components) {
        addCell(cell, text)
        return
      }
      flushTable()
      blocks.append(block(for: components, text))
    }

    mutating func finish() -> [Block] {
      flushTable()
      return blocks
    }

    private mutating func addCell(_ cell: TableCell, _ text: AttributedString) {
      if table?.id != cell.tableID {
        flushTable()
        table = PendingTable(id: cell.tableID, width: cell.width)
      }
      table?.add(text, column: cell.column, row: cell.rowID, inHeader: cell.inHeader)
    }

    private mutating func flushTable() {
      if let rows = table?.rows, !rows.isEmpty { blocks.append(.table(rows: rows)) }
      table = nil
    }

    private mutating func block(for components: [PresentationIntent.IntentType], _ text: AttributedString) -> Block {
      var level: Int?
      var language: String??
      var isRule = false
      var item: (identity: Int, ordinal: Int)?
      var ordered: Bool?
      var listDepth = 0
      var inQuote = false
      for component in components {  // innermost first
        switch component.kind {
        case .header(let l): level = level ?? l
        case .codeBlock(let hint): language = language ?? .some(Self.firstWord(hint))
        case .thematicBreak: isRule = true
        case .blockQuote: inQuote = true
        case .listItem(let n): item = item ?? (component.identity, n)
        case .orderedList: ordered = ordered ?? true; listDepth += 1
        case .unorderedList: ordered = ordered ?? false; listDepth += 1
        default: break
        }
      }
      if isRule { return .rule }
      if let language {
        let source = Self.dropTrailingNewlines(String(text.characters))
        return language?.lowercased() == "mermaid" ? .diagram(source) : .code(text: source, language: language)
      }
      if let level { return .heading(level: level, text: Self.trimmed(text)) }
      if let item {
        let first = itemsShown.insert(item.identity).inserted
        let marker = first ? (ordered == true ? "\(item.ordinal)." : "•") : ""
        return .item(marker: marker, depth: max(0, listDepth - 1), text: Self.trimmed(text))
      }
      return inQuote ? .quote(Self.trimmed(text)) : .text(Self.trimmed(text))
    }

    private static func firstWord(_ hint: String?) -> String? {
      hint?.split(whereSeparator: \.isWhitespace).first.map(String.init)
    }

    private static func dropTrailingNewlines(_ s: String) -> String {
      var s = s
      while s.last?.isNewline == true { s.removeLast() }
      return s
    }

    private static func trimmed(_ text: AttributedString) -> AttributedString {
      var text = text
      while text.characters.last?.isNewline == true { text.characters.removeLast() }
      return text
    }
  }

  /// Where one run sits in a table.
  private struct TableCell {
    let tableID: Int
    let rowID: Int
    let column: Int
    let width: Int
    let inHeader: Bool

    init?(_ components: [PresentationIntent.IntentType]) {
      var column: Int?
      var row: Int?
      var inHeader = false
      var table: (id: Int, width: Int)?
      for component in components {
        switch component.kind {
        case .tableCell(let c): column = c
        case .tableHeaderRow: row = component.identity; inHeader = true
        case .tableRow: row = component.identity
        case .table(let columns): table = (component.identity, columns.count)
        default: break
        }
      }
      guard let column, let row, let table else { return nil }
      (tableID, rowID, self.column, width, self.inHeader) = (table.id, row, column, table.width, inHeader)
    }
  }

  /// A table being read: rows are as wide as the header, short rows padded with empty cells.
  private struct PendingTable {
    let id: Int
    let width: Int
    private(set) var rows: [[AttributedString]] = []
    private var currentRow: Int?

    init(id: Int, width: Int) {
      self.id = id
      self.width = width
    }

    mutating func add(_ text: AttributedString, column: Int, row: Int, inHeader: Bool) {
      if currentRow != row {
        // Foundation gives no run for a blank header, so the first row seen can be data.
        if rows.isEmpty && !inHeader { rows.append(emptyRow) }
        rows.append(emptyRow)
        currentRow = row
      }
      // Foundation already cuts cells past the header's width; this keeps it that way.
      guard let last = rows.indices.last, rows[last].indices.contains(column) else { return }
      rows[last][column].append(text)
    }

    private var emptyRow: [AttributedString] { Array(repeating: AttributedString(), count: width) }
  }
}
