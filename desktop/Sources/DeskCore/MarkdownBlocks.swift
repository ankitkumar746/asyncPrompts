import Foundation

/// A card's Markdown as plain blocks. No fonts or colours: the view adds them.
public enum Block: Equatable, Sendable {
  case text(AttributedString)
  case heading(level: Int, text: AttributedString)
  /// `depth` is 0 for a top-level list. `marker` is empty for a second paragraph in the same item.
  case item(marker: String, depth: Int, text: AttributedString)
  case quote(AttributedString)
  case code(text: String, language: String?)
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
    let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .full)
    guard let all = try? AttributedString(markdown: source, options: options) else {
      // Unreadable: show the words as they are.
      return source.allSatisfy(\.isWhitespace) ? [] : [.text(AttributedString(source))]
    }
    var builder = Builder()
    for (intent, range) in all.runs[\.presentationIntent] {
      builder.add(intent?.components ?? [], safeText(all[range]))
    }
    return builder.finish()
  }

  /// Only web pages can be opened from a card.
  private static func isWebLink(_ url: URL) -> Bool {
    guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return false }
    return url.host(percentEncoded: false)?.isEmpty == false
  }

  /// The words with their styling, minus block structure, images and unsafe links.
  private static func safeText(_ slice: AttributedSubstring) -> AttributedString {
    var part = AttributedString(slice)
    part.presentationIntent = nil  // block structure is in the Block, not the text
    part.listItemDelimiter = nil
    // Look first, change after: never change text while walking its runs.
    var unsafeLinks: [Range<AttributedString.Index>] = []
    var images: [Range<AttributedString.Index>] = []
    var hasBareImage = false
    for run in part.runs {
      if let link = run.link, !isWebLink(link) { unsafeLinks.append(run.range) }
      if run.imageURL != nil {
        images.append(run.range)
        hasBareImage = hasBareImage || isPlaceholder(part[run.range])
      }
    }
    for range in unsafeLinks { part[range].link = nil }
    if hasBareImage { return withImageAddresses(part) }
    for range in images { part[range].imageURL = nil }
    return part
  }

  /// An image without alternative text is one placeholder character, not words.
  private static func isPlaceholder(_ text: AttributedSubstring) -> Bool {
    text.characters.allSatisfy { $0 == "\u{FFFC}" || $0.isWhitespace }
  }

  /// Rare path: rebuild the text, run by run, so a bare image shows its address.
  private static func withImageAddresses(_ part: AttributedString) -> AttributedString {
    var out = AttributedString()
    for run in part.runs {
      var attributes = run.attributes
      attributes.imageURL = nil
      var words = String(part[run.range].characters)
      if let image = run.imageURL, isPlaceholder(part[run.range]) { words = image.absoluteString }
      out.append(AttributedString(words, attributes: attributes))
    }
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
      table?.add(text, column: cell.column, row: cell.rowID)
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

    init?(_ components: [PresentationIntent.IntentType]) {
      var column: Int?
      var row: Int?
      var table: (id: Int, width: Int)?
      for component in components {
        switch component.kind {
        case .tableCell(let c): column = c
        case .tableHeaderRow, .tableRow: row = component.identity
        case .table(let columns): table = (component.identity, columns.count)
        default: break
        }
      }
      guard let column, let row, let table else { return nil }
      (tableID, rowID, self.column, width) = (table.id, row, column, table.width)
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

    mutating func add(_ text: AttributedString, column: Int, row: Int) {
      if currentRow != row {
        rows.append(Array(repeating: AttributedString(), count: width))
        currentRow = row
      }
      guard !rows.isEmpty, column >= 0 else { return }
      let last = rows.count - 1
      if column >= rows[last].count {  // a row longer than its header
        rows[last] += Array(repeating: AttributedString(), count: column + 1 - rows[last].count)
      }
      rows[last][column].append(text)
    }
  }
}
