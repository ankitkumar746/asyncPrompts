import DeskCore
import SwiftUI

/// A card's formatted text. Nothing in it is loaded, run or opened by itself.
struct MarkdownView: View {
  private let source: String
  /// Opens the card on the web page, which draws what is not drawn here: diagrams and
  /// the rest of very large tables.
  private let onOpenPage: () -> Void
  // Written out, because the `@State` shorthand needs full Xcode.
  private let parsed = State(initialValue: ParsedOnce())
  private let scrolls = State(initialValue: true)
  @Environment(\.hasLinkTips) private var hasLinkTips
  @Environment(\.isPicture) private var isPicture
  @Environment(\.accessibilityEnabled) private var hasScreenReader
  @Environment(\.isInLazyStack) private var isInLazyStack
  @Environment(\.pictureRoom) private var pictureRoom
  @Environment(WindowParts.self) private var window: WindowParts?

  init(_ source: String, onOpenPage: @escaping () -> Void) {
    self.source = source
    self.onOpenPage = onOpenPage
  }

  var body: some View {
    Group {
      if Self.isSpread(source, isInLazyStack: isInLazyStack, hasScreenReader: hasScreenReader) {
        all
      } else if hasLinkTips {
        stack
      } else {
        stack.linkTips()
      }
    }
    .fixedSize(horizontal: false, vertical: true)  // never cut short
    .font(MarkdownFonts.text).lineSpacing(4).textSelection(.enabled)
  }

  /// Whether each block stands in the lazy stack around this view by itself. Another lazy
  /// stack in there would make the text jump: its height is first guessed, then right.
  /// So all blocks are made at once, but not for a very long text: that took 60 to 70 MB.
  static func isSpread(_ source: String, isInLazyStack: Bool, hasScreenReader: Bool) -> Bool {
    isInLazyStack && !hasScreenReader && source.utf8.count > 4000
  }

  private var all: some View {
    let whole = parsed.wrappedValue.blocks(of: source, sharing: window?.texts)
    let blocks = isPicture ? pictureRoom.map(whole.filling) ?? whole : whole
    return ForEach(blocks.indices, id: \.self) { view(of: blocks[$0]) }
  }

  private var stack: some View {
    Group {
      // A lazy stack makes only the blocks in sight. A screen reader finds no others, and
      // where nothing scrolls it can leave out the last ones for good.
      if isPicture || hasScreenReader || isInLazyStack || !scrolls.wrappedValue {
        VStack(alignment: .leading, spacing: 11) { all }
      } else {
        LazyVStack(alignment: .leading, spacing: 11) { all }
      }
    }
    .onGeometryChange(for: Bool.self) { $0.bounds(of: .scrollView(axis: .vertical)) != nil } action: {
      scrolls.wrappedValue = $0
    }
  }

  @ViewBuilder private func view(of block: Block) -> some View {
    switch block {
    case .text(let text): MarkdownWords(text: text)
    case .heading(let level, let text): MarkdownWords(text: text, style: .heading(level))
    case .item(let marker, let depth, let text):
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        Text(verbatim: marker).foregroundStyle(Type.ink3).frame(minWidth: 16, alignment: .trailing)
          .accessibilityHidden(marker.isEmpty)
        MarkdownWords(text: text)
      }
      // Deeper ones stay where they are, or no room is left for their words.
      .padding(.leading, CGFloat(min(depth, 8)) * 18)
    case .quote(let text):
      MarkdownWords(text: text).foregroundStyle(Type.ink3).padding(.leading, 13)
        .overlay(alignment: .leading) { Type.rule.frame(width: 2) }
    case .code(let text, _, let hasColours): MarkdownCode(text: text, hasColours: hasColours)
    case .diagram:
      OpenPageButton(title: "Diagram: open on the web page", action: onOpenPage)
    case .table(let rows): MarkdownTable(rows: rows, onOpenPage: onOpenPage)
    case .rule: Type.rule.frame(height: 1)
    }
  }
}

nonisolated private struct IsInLazyStackKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
  /// Set it on what a lazy stack holds, for the `MarkdownView`s in there. One that stands
  /// in a row or a narrower stack hears it too, but the hub keeps those texts short.
  var isInLazyStack: Bool {
    get { self[IsInLazyStackKey.self] }
    set { self[IsInLazyStackKey.self] = newValue }
  }
}

struct OpenPageButton: View {
  let title: String
  let action: () -> Void
  var body: some View {
    Button(action: action) {
      Label(title, systemImage: "arrow.up.right.square")
        .font(Type.ui(14, 500)).foregroundStyle(Type.blue).contentShape(.rect)
    }.buttonStyle(.plain)
  }
}

// MARK: - Words

/// One stretch of text with its styling and links.
struct MarkdownWords: View {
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

/// Says whether its content is on screen or will soon be. What is drawn takes memory,
/// visible or not: a card of 20,000 characters took 90 MB. So the rest is only
/// measured, which keeps the scroll bar right.
struct NearSight<Content: View>: View {
  @ViewBuilder let content: (Bool) -> Content
  private let isNear = State(initialValue: false)
  /// A lazy stack puts a view away while it is still near, and keeps what it drew. When
  /// the view comes back it is as near as before, so nothing new is said about that.
  private let isPutAway = State(initialValue: false)
  @Environment(\.isPicture) private var isPicture

  init(@ViewBuilder content: @escaping (Bool) -> Content) { self.content = content }

  var body: some View {
    Group { content(isNear.wrappedValue && !isPutAway.wrappedValue || isPicture) }
      .onGeometryChange(for: Bool.self) { $0.isInSight(within: 200) } action: {
        isNear.wrappedValue = $0
      }
      .onAppear { isPutAway.wrappedValue = false }
      .onDisappear { isPutAway.wrappedValue = true }
  }
}

extension View {
  /// Takes up its place and draws nothing. Text that can be selected holds a view of
  /// AppKit for that, also when hidden, so it can't be here.
  func onlyMeasured() -> some View { textSelection(.disabled).hidden() }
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
enum MarkdownFonts {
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

extension MarkdownWords.Style {
  /// nil: the text around it decides.
  var font: Font? {
    switch self {
    case .plain: nil
    case .heading: MarkdownFonts.heading
    case .cell: MarkdownFonts.cell
    case .headerCell: MarkdownFonts.headerCell
    }
  }
  func font(bold: Bool, italic: Bool) -> Font {
    let fonts =
      switch self {
      case .plain: MarkdownFonts.textSet
      case .heading: MarkdownFonts.headingSet
      case .cell, .headerCell: MarkdownFonts.cellSet
      }
    return italic ? (bold ? fonts.boldItalic : fonts.italic) : fonts.bold
  }
}

extension View {
  @ViewBuilder func styled(_ style: MarkdownWords.Style) -> some View {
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
  func dressed(_ style: MarkdownWords.Style) -> AttributedString {
    var text = self
    for run in runs {
      guard let intent = run.inlinePresentationIntent else { continue }
      var look = AttributeContainer()
      if intent.contains(.code) {
        look.swiftUI.font = MarkdownFonts.code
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
