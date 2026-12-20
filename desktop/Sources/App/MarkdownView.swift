import DeskCore
import SwiftUI

/// A card's formatted text. Nothing in it is loaded, run or opened by itself.
struct MarkdownView: View {
  private let source: String
  /// The button of a diagram: those are drawn on the web page only.
  private let onDiagram: () -> Void
  // Written out, because the `@State` shorthand needs full Xcode.
  private let parsed = State(initialValue: ParsedOnce())
  @Environment(\.hasLinkTips) private var hasLinkTips
  @Environment(\.openURL) private var openURL

  init(_ source: String, onDiagram: @escaping () -> Void) {
    self.source = source
    self.onDiagram = onDiagram
  }

  var body: some View {
    if hasLinkTips { blocks } else { blocks.linkTips() }
  }

  private var blocks: some View {
    let blocks = parsed.wrappedValue.blocks(of: source)
    return VStack(alignment: .leading, spacing: 11) {
      ForEach(blocks.indices, id: \.self) { view(of: blocks[$0]) }
    }
    .fixedSize(horizontal: false, vertical: true)  // never cut short
    .font(Fonts.text).lineSpacing(4).textSelection(.enabled).tint(Type.blue)
    .environment(\.openURL, OpenURLAction { url in
      // The parser keeps no other links; asked again here, where it counts.
      if let link = LinkAddress(url) { openURL(link.url) }
      return .handled
    })
  }

  @ViewBuilder private func view(of block: Block) -> some View {
    switch block {
    case .text(let text): Words(text: text)
    case .heading(let level, let text): Words(text: text, style: .heading(level))
    case .item(let marker, let depth, let text):
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        Text(verbatim: marker).foregroundStyle(Type.ink3).frame(minWidth: 16, alignment: .trailing)
          .accessibilityHidden(marker.isEmpty)
        Words(text: text)
      }
      // Deeper ones stay where they are, or no room is left for their words.
      .padding(.leading, CGFloat(min(depth, 8)) * 18)
    case .quote(let text):
      Words(text: text).foregroundStyle(Type.ink3).padding(.leading, 13)
        .overlay(alignment: .leading) { Type.rule.frame(width: 2) }
    case .code(let text, _): Code(text: text)
    case .diagram:
      Button(action: onDiagram) {
        Label("Diagram: open on the web page", systemImage: "arrow.up.right.square")
          .font(Type.ui(14, 500)).foregroundStyle(Type.blue).contentShape(.rect)
      }.buttonStyle(.plain)
    case .table(let rows): Table(rows: rows)
    case .rule: Type.rule.frame(height: 1)
    }
  }
}

// MARK: - Words

/// One stretch of text with its styling and links.
private struct Words: View {
  enum Style: Equatable {
    case plain, heading(Int), cell, headerCell
  }
  let text: AttributedString
  var style = Style.plain

  var body: some View {
    NearSight { isNear in
      let parts = text.linkParts
      if !isNear {
        parts.drawn(style).styled(style).onlyMeasured()
          .accessibilityRepresentation { SpokenWords(parts: parts, style: style) }
      } else if parts.contains(where: { $0.link != nil }) {
        LinkedWords(parts: parts, style: style)
      } else {
        parts.drawn(style).styled(style)
      }
    }
  }
}

/// The whole text, then each link by itself, so that VoiceOver can open it. All in
/// one place, because VoiceOver goes by place.
private struct SpokenWords: View {
  let parts: [LinkPart]
  let style: Words.Style
  var body: some View {
    ZStack(alignment: .topLeading) {
      Text(verbatim: parts.map(\.spoken).joined()).styled(style)
      ForEach(parts.indices, id: \.self) { index in
        if let link = parts[index].link {
          Link(destination: link.url) { Text(verbatim: parts[index].spoken) }
        }
      }
    }
  }
}

/// Says whether its content is on screen or will soon be. What is drawn takes memory,
/// visible or not: a card of 20,000 characters took 90 MB. So the rest is only
/// measured, which keeps the scroll bar right.
private struct NearSight<Content: View>: View {
  @ViewBuilder let content: (Bool) -> Content
  private let isNear = State(initialValue: false)
  @Environment(\.inPicture) private var inPicture

  init(@ViewBuilder content: @escaping (Bool) -> Content) { self.content = content }

  var body: some View {
    Group { content(isNear.wrappedValue || inPicture) }
      .onGeometryChange(for: Bool.self) { $0.isInSight(within: 200) } action: {
        isNear.wrappedValue = $0
      }
  }
}

extension View {
  /// Takes up its place and draws nothing. Text that can be selected holds a view of
  /// AppKit for that, also when hidden, so it can't be here.
  fileprivate func onlyMeasured() -> some View { textSelection(.disabled).hidden() }
}

extension GeometryProxy {
  /// Whether a part of this view is in the visible part of the scroll view around it,
  /// or no further away than `margin`. True without a scroll view.
  nonisolated func isInSight(within margin: CGFloat = 0) -> Bool {
    let visible = bounds(of: .scrollView(axis: .vertical))?.insetBy(dx: 0, dy: -margin)
    return visible?.intersects(CGRect(origin: .zero, size: size)) ?? true
  }
}

/// The fonts of a card's text, each made once and not for every bold word.
private enum Fonts {
  static let text = Type.serif(17.5)
  static let code = Type.mono(15)
  static let codeBlock = Type.mono(14)
  static let heading = Type.serif(20, 600)
  static let cell = Type.ui(15)
  static let headerCell = Type.ui(15, 600)
  static let textSet = Set(17.5)
  static let headingSet = Set(20)
  // The font of the cells has no italic letters.
  static let cellSet = Set(16.5, bold: Type.ui(15, 700))

  struct Set {
    let bold, italic, boldItalic: Font
    init(_ size: CGFloat, bold: Font? = nil) {
      self.bold = bold ?? Type.serif(size, 700)
      italic = Type.serif(size, italic: true)
      boldItalic = Type.serif(size, 700, italic: true)
    }
  }
}

extension Words.Style {
  /// nil: the text around it decides.
  fileprivate var font: Font? {
    switch self {
    case .plain: nil
    case .heading: Fonts.heading
    case .cell: Fonts.cell
    case .headerCell: Fonts.headerCell
    }
  }
  fileprivate func font(bold: Bool, italic: Bool) -> Font {
    let fonts =
      switch self {
      case .plain: Fonts.textSet
      case .heading: Fonts.headingSet
      case .cell, .headerCell: Fonts.cellSet
      }
    return italic ? (bold ? fonts.boldItalic : fonts.italic) : fonts.bold
  }
}

extension View {
  @ViewBuilder fileprivate func styled(_ style: Words.Style) -> some View {
    if case .heading(let level) = style {
      font(style.font).accessibilityAddTraits(.isHeader)
        .accessibilityHeading(AccessibilityHeadingLevel(rawValue: UInt(level)) ?? .unspecified)
    } else if let font = style.font {
      self.font(font)
    } else {
      self
    }
  }
}

extension AttributedString {
  /// With the app's own fonts for bold, italic and code.
  fileprivate func dressed(_ style: Words.Style) -> AttributedString {
    var text = self
    for run in runs {
      guard let intent = run.inlinePresentationIntent else { continue }
      var look = AttributeContainer()
      if intent.contains(.code) {
        look.swiftUI.font = Fonts.code
        look.swiftUI.backgroundColor = Type.sunken
      } else if intent.contains(.stronglyEmphasized) || intent.contains(.emphasized) {
        look.swiftUI.font = style.font(
          bold: intent.contains(.stronglyEmphasized), italic: intent.contains(.emphasized))
      }
      if intent.contains(.strikethrough) { look.swiftUI.strikethroughStyle = .single }
      text[run.range].inlinePresentationIntent = nil
      text[run.range].mergeAttributes(look)
    }
    return text
  }
}

// MARK: - Links

/// Marks the words of a link, to find where they were drawn.
private struct LinkMark: TextAttribute {
  let link: LinkAddress
}

extension [LinkPart] {
  /// The parts as one text, each link with its mark.
  fileprivate func drawn(_ style: Words.Style) -> Text {
    Self.joined(
      map { part in
        let text = Text(part.text.dressed(style))
        return part.link.map { text.customAttribute(LinkMark(link: $0)) } ?? text
      }[...])
  }

  /// Two by two, because SwiftUI shows nothing at all when some hundred are joined at once.
  private static func joined(_ texts: ArraySlice<Text>) -> Text {
    guard texts.count > 1 else { return texts.first ?? Text(verbatim: "") }
    let middle = texts.startIndex + texts.count / 2
    return Text("\(joined(texts[..<middle]))\(joined(texts[middle...]))")
  }
}

/// A text with links: says where the one under the pointer leads (`linkTips`).
private struct LinkedWords: View {
  struct Area: Equatable {
    var link: LinkAddress
    var rect: CGRect
  }
  let parts: [LinkPart]
  let style: Words.Style
  private let pointed = State<Area?>(initialValue: nil)
  @Environment(\.inPicture) private var inPicture
  @Environment(\.openURL) private var openURL

  init(parts: [LinkPart], style: Words.Style) {
    self.parts = parts
    self.style = style
  }

  var body: some View {
    parts.drawn(style).styled(style)
      .overlayPreferenceValue(Text.LayoutKey.self) { layouts in
        GeometryReader { space in
          if !inPicture {
            LinkPointer(areas: Self.areas(in: layouts, space)) {
              pointed.wrappedValue = $0
            } onClick: {
              openURL($0.url)
            }
          }
          if let area = pointed.wrappedValue {
            Color.clear.allowsHitTesting(false)
              .anchorPreference(key: LinkTip.self, value: .rect(area.rect)) {
                LinkTip.Pointed(link: area.link, place: $0)
              }
          }
        }
      }
      .accessibilityRepresentation { SpokenWords(parts: parts, style: style) }
  }

  private static func areas(in layouts: Text.LayoutKey.Value, _ space: GeometryProxy) -> [Area] {
    layouts.flatMap { text in
      let origin = space[text.origin]
      return text.layout.flatMap { line in
        line.compactMap { run in
          run[LinkMark.self].map {
            let rect = run.typographicBounds.rect
            return Area(link: $0.link, rect: rect.offsetBy(dx: origin.x, dy: origin.y))
          }
        }
      }
    }
  }
}

/// Lies over the links of a text: tells which one is under the pointer, also while
/// another app is in front, and takes the clicks on them. The text itself misses
/// those once a part of it was selected. All other clicks go through to the text.
private struct LinkPointer: NSViewRepresentable {
  let areas: [LinkedWords.Area]
  let onPoint: (LinkedWords.Area?) -> Void
  let onClick: (LinkAddress) -> Void

  final class Tracker: NSView {
    var areas: [LinkedWords.Area] = [] {
      didSet { if areas != oldValue { window?.invalidateCursorRects(for: self) } }
    }
    var onPoint: ((LinkedWords.Area?) -> Void)?
    var onClick: ((LinkAddress) -> Void)?
    private var pointed: LinkedWords.Area?
    private var pressed: LinkAddress?

    private func area(at point: NSPoint) -> LinkedWords.Area? {
      areas.first { $0.rect.contains(point) }
    }
    private func area(under event: NSEvent) -> LinkedWords.Area? {
      area(at: convert(event.locationInWindow, from: nil))
    }

    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? {
      area(at: convert(point, from: superview)) == nil ? nil : self
    }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) { pressed = area(under: event)?.link }
    override func mouseUp(with event: NSEvent) {
      if let pressed, pressed == area(under: event)?.link { onClick?(pressed) }
      pressed = nil
    }

    override func resetCursorRects() {
      for area in areas { addCursorRect(area.rect, cursor: .pointingHand) }
    }
    override func updateTrackingAreas() {
      super.updateTrackingAreas()
      trackingAreas.forEach(removeTrackingArea)
      addTrackingArea(
        NSTrackingArea(
          rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeAlways, .inVisibleRect],
          owner: self))
    }
    override func mouseEntered(with event: NSEvent) { point(to: area(under: event)) }
    override func mouseMoved(with event: NSEvent) { point(to: area(under: event)) }
    override func mouseExited(with event: NSEvent) { point(to: nil) }
    private func point(to area: LinkedWords.Area?) {
      guard area != pointed else { return }
      pointed = area
      onPoint?(area)
    }
  }

  func makeNSView(context: Context) -> Tracker { Tracker() }
  func updateNSView(_ view: Tracker, context: Context) {
    view.areas = areas
    view.onPoint = onPoint
    view.onClick = onClick
  }
}

/// The link under the pointer, on its way to `linkTips`.
nonisolated private struct LinkTip: PreferenceKey {
  struct Pointed {
    var link: LinkAddress
    var place: Anchor<CGRect>
  }
  static let defaultValue: Pointed? = nil
  static func reduce(value: inout Pointed?, nextValue: () -> Pointed?) {
    value = value ?? nextValue()
  }
}

nonisolated private struct HasLinkTipsKey: EnvironmentKey {
  static let defaultValue = false
}
extension EnvironmentValues {
  fileprivate var hasLinkTips: Bool {
    get { self[HasLinkTipsKey.self] }
    set { self[HasLinkTipsKey.self] = newValue }
  }
}

extension View {
  /// Shows the real address of the link under the pointer, over everything in this
  /// view. Put it on the whole window's content: without it each `MarkdownView` does
  /// this for itself, where a scroll view around it can cut the box off.
  func linkTips() -> some View {
    environment(\.hasLinkTips, true)
      .overlayPreferenceValue(LinkTip.self) { tip in
        GeometryReader { space in
          if let tip {
            Beside(target: space[tip.place]) { LinkTipBox(link: tip.link) }
          }
        }
        .allowsHitTesting(false).accessibilityHidden(true)
      }
  }
}

/// Puts its one view beside `target` (see `BoxPlace`).
private struct Beside: Layout {
  let target: CGRect

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    proposal.replacingUnspecifiedDimensions()
  }
  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    for view in subviews {
      let limit = ProposedViewSize(width: min(bounds.width, 440), height: nil)
      let origin = BoxPlace.origin(
        of: view.sizeThatFits(limit), beside: target, in: bounds.size, gap: 7)
      view.place(
        at: CGPoint(x: bounds.minX + origin.x, y: bounds.minY + origin.y), proposal: limit)
    }
  }
}

/// The site by itself and never cut short; then the whole address.
private struct LinkTipBox: View {
  let link: LinkAddress
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(verbatim: link.host).font(Type.ui(13.5, 600))
      Text("\(Text(verbatim: link.before))\(Text(verbatim: link.host).foregroundStyle(Type.ink))\(Text(verbatim: link.after))")
        .font(Type.mono(12.5)).foregroundStyle(Type.ink3).lineLimit(3)
    }
    .foregroundStyle(Type.ink).padding(.horizontal, 14).padding(.vertical, 10)
    .background(
      RoundedRectangle(cornerRadius: 9)
        .fill(Type.paper.shadow(.drop(color: .black.opacity(0.4), radius: 12, y: 5))))
  }
}

// MARK: - Code and tables

private struct Code: View {
  let text: String
  var body: some View {
    NearSight { isNear in
      if isNear {
        Sideways { block(Text(coloured)) }
      } else {
        block(Text(verbatim: text)).cutSideways().onlyMeasured()
          .accessibilityRepresentation { Text(verbatim: text) }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Type.sunken, in: .rect(cornerRadius: 9)).clipShape(.rect(cornerRadius: 9))
  }

  private func block(_ text: Text) -> some View {
    text.font(Fonts.codeBlock).fixedSize().padding(14)
  }

  /// The colours are the website's.
  private var coloured: AttributedString {
    var all = AttributedString()
    var at = text.startIndex
    for part in CodeParts.find(in: text) {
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
    case .keyword: Type.rgb(0x8A2B8F)
    case .text: Type.rgb(0x2E6B1F)
    case .comment: Type.ink3
    }
  }
}

private struct Table: View {
  let rows: [[AttributedString]]
  var body: some View {
    NearSight { isNear in
      if isNear {
        // A long table is near with some of its rows only, so each cell looks for itself.
        Sideways { table { Words(text: $0, style: $1) } }
      } else {
        table { $0.linkParts.drawn($1).styled($1) }.cutSideways().onlyMeasured()
          .accessibilityRepresentation { spoken }
      }
    }
  }

  private func table(_ cell: @escaping (AttributedString, Words.Style) -> some View) -> some View {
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
      ForEach(rows.indices, id: \.self) { row in
        let cells = rows[row].map { $0.linkParts.map(\.spoken).joined() }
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

/// As it is when it fits, and in a view that scrolls sideways when it is wider.
private struct Sideways<Content: View>: View {
  @ViewBuilder let content: Content
  @Environment(\.inPicture) private var inPicture
  var body: some View {
    if inPicture {
      content.cutSideways()
    } else {
      ViewThatFits(in: .horizontal) {
        content
        ScrollView(.horizontal) { content }
      }
    }
  }
}

extension View {
  /// As `Sideways` shows it at first, without a view that scrolls.
  fileprivate func cutSideways() -> some View {
    frame(minWidth: 0, maxWidth: .infinity, alignment: .leading).clipped()
  }
}

nonisolated private struct InPictureKey: EnvironmentKey {
  static let defaultValue = false
}
extension EnvironmentValues {
  /// Set it while drawing into a picture: `ImageRenderer` can't draw AppKit's views
  /// and scroll views, so plain drawings take their place.
  var inPicture: Bool {
    get { self[InPictureKey.self] }
    set { self[InPictureKey.self] = newValue }
  }
}
