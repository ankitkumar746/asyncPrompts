import DeskCore
import SwiftUI

struct MarkdownCode: View {
  let text: String
  let hasColours: Bool
  var body: some View {
    NearSight { isNear in
      if isNear {
        Sideways { block(Text(coloured)) }
      } else {
        Sideways(isDrawn: false) { block(Text(verbatim: text)) }
          .accessibilityRepresentation { Text(verbatim: text) }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Type.sunken, in: .rect(cornerRadius: 9)).clipShape(.rect(cornerRadius: 9))
  }

  private func block(_ text: Text) -> some View {
    text.font(MarkdownFonts.codeBlock).fixedSize().padding(14)
  }

  /// The colours are the website's.
  private var coloured: AttributedString {
    var all = AttributedString()
    var at = text.startIndex
    for part in hasColours ? CodeParts.find(in: text) : [] {
      all += AttributedString(text[at..<part.range.lowerBound])
      var piece = AttributedString(text[part.range])
      piece.swiftUI.foregroundColor = color(of: part.kind)
      all += piece
      at = part.range.upperBound
    }
    return all + AttributedString(text[at...])
  }

  private func color(of kind: CodeParts.Kind) -> Color {
    switch kind {
    case .keyword: Type.pair(0x8A2B8F, 0xE2A6EF)
    case .text: Type.pair(0x2E6B1F, 0xA8D58B)
    case .comment: Type.ink3
    }
  }
}

struct MarkdownTable: View {
  private let part: TablePart
  private let onOpenPage: () -> Void

  init(rows: [[AttributedString]], onOpenPage: @escaping () -> Void) {
    part = TablePart(of: rows)
    self.onOpenPage = onOpenPage
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      NearSight { isNear in
        if isNear {
          // A long table is near with some of its rows only, so each cell looks for itself.
          Sideways { table { MarkdownWords(text: $0, style: $1) } }
        } else {
          Sideways(isDrawn: false) { table { $0.linkParts.drawn($1).styled($1) } }
            .accessibilityRepresentation { spoken }
        }
      }
      if let missing = part.missing {
        Text(missing).font(Type.ui(14)).foregroundStyle(Type.ink3)
        OpenPageButton(title: "Open on the web page", action: onOpenPage)
      }
    }
  }

  private func table(_ cell: @escaping (AttributedString, MarkdownWords.Style) -> some View) -> some View {
    let rows = part.rows
    let columns = rows.first?.count ?? 0
    return TableLayout(columns: columns) {
      ForEach(0..<rows.count * columns, id: \.self) { index in
        let row = index / columns
        cell(rows[row][index % columns], row == 0 ? .headerCell : .cell)
      }
      ForEach(0..<max(0, rows.count - 1), id: \.self) { _ in Type.rule }
    }
  }

  private var spoken: some View {
    VStack {
      ForEach(part.rows.indices, id: \.self) { row in
        let cells = part.rows[row].map { $0.linkParts.map(\.spoken).joined() }
        Text(verbatim: cells.joined(separator: ", "))
      }
    }
  }
}

/// Cells row by row, then the lines between the rows.
private struct TableLayout: Layout {
  let columns: Int
  private let gap = CGSize(width: 26, height: 8)

  init(columns: Int) { self.columns = columns }

  struct Cache {
    var ideal: [CGFloat]
    /// The last measures, and the width they are for.
    var last: (width: CGFloat?, widths: [CGFloat], heights: [CGFloat])?
  }
  func makeCache(subviews: Subviews) -> Cache {
    var ideal = [CGFloat](repeating: 0, count: columns)
    for index in 0..<cells(subviews) {
      let width = subviews[index].sizeThatFits(.unspecified).width
      ideal[index % columns] = max(ideal[index % columns], width.rounded(.up))
    }
    return Cache(ideal: ideal)
  }

  /// `rows * columns` cells and `rows - 1` lines.
  private func rows(_ subviews: Subviews) -> Int { (subviews.count + 1) / (columns + 1) }
  private func cells(_ subviews: Subviews) -> Int { rows(subviews) * columns }

  private func measure(_ subviews: Subviews, for width: CGFloat?, _ cache: inout Cache) -> (
    widths: [CGFloat], heights: [CGFloat]
  ) {
    if let last = cache.last, last.width == width { return (last.widths, last.heights) }
    let widths = TableWidths.fit(cache.ideal, into: width, gap: gap.width)
    var heights = [CGFloat](repeating: 0, count: rows(subviews))
    for index in 0..<cells(subviews) {
      let size = subviews[index].sizeThatFits(.init(width: widths[index % columns], height: nil))
      heights[index / columns] = max(heights[index / columns], size.height)
    }
    cache.last = (width, widths, heights)
    return (widths, heights)
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
    let (widths, heights) = measure(subviews, for: proposal.width, &cache)
    let lines = CGFloat(max(0, heights.count - 1))
    return CGSize(
      width: widths.reduce(0, +) + gap.width * CGFloat(max(0, columns - 1)),
      height: heights.reduce(0, +) + lines * (2 * gap.height + 1))
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache
  ) {
    let (widths, heights) = measure(subviews, for: proposal.width, &cache)
    var y = bounds.minY
    for row in heights.indices {
      var x = bounds.minX
      for column in 0..<columns {
        subviews[row * columns + column].place(
          at: CGPoint(x: x, y: y), proposal: .init(width: widths[column], height: heights[row]))
        x += widths[column] + gap.width
      }
      y += heights[row] + gap.height
      guard row < heights.count - 1 else { break }
      subviews[cells(subviews) + row].place(
        at: CGPoint(x: bounds.minX, y: y), proposal: .init(width: bounds.width, height: 1))
      y += 1 + gap.height
    }
  }
}

/// As it is when it fits, and in a view that scrolls sideways when it is wider. It has
/// the same height whether drawn or only measured, or a card would jump while scrolling.
private struct Sideways<Content: View>: View {
  var isDrawn = true
  @ViewBuilder let content: Content
  @Environment(\.isPicture) private var isPicture

  /// How high the bar under the content is, for those who always show scroll bars.
  private var bar: CGFloat {
    NSScroller.preferredScrollerStyle == .legacy
      ? NSScroller.scrollerWidth(for: .regular, scrollerStyle: .legacy) : 0
  }

  var body: some View {
    if isPicture {
      cut
    } else if isDrawn {
      ViewThatFits(in: .horizontal) {
        content
        if bar == 0 {
          ScrollView(.horizontal) { content }
        } else {
          // macOS counts the bar only after it was drawn once, so this says the height.
          cut.padding(.bottom, bar).onlyMeasured().overlay { ScrollView(.horizontal) { content } }
        }
      }
    } else if bar == 0 {
      cut.onlyMeasured()
    } else {
      ViewThatFits(in: .horizontal) {
        content
        cut.padding(.bottom, bar)
      }.onlyMeasured()
    }
  }

  /// What can be seen before scrolling.
  private var cut: some View {
    content.frame(minWidth: 0, maxWidth: .infinity, alignment: .leading).clipped()
  }
}
