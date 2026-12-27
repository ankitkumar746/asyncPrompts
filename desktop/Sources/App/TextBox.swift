import AppKit
import DeskCore
import SwiftUI

/// A text field that grows with its text, and then scrolls. SwiftUI's own shows
/// its text from the top as soon as the cursor is elsewhere, and forgets where the
/// cursor was. Return makes a new line (`WindowKey`).
struct TextBox: View {
  let hint: String
  @Binding var text: String
  /// How many lines it is tall, at least and at most.
  var lines = 1...5
  var look = Look.paper
  /// Where it was left, by its name on the board.
  let name: String
  /// Each change puts the cursor in it; 0 does not.
  var calls = 0
  var onClick: () -> Void = {}
  var onPictures: ([PastedPicture]) -> Void = { _ in }
  var onCursor: (Bool) -> Void = { _ in }
  @Environment(WindowParts.self) private var window
  @Environment(\.isPicture) private var isPicture

  struct Look: Equatable {
    var ink: Color
    var hint: Color
    var cursor: NSColor?
    static let paper = Look(ink: Type.ink, hint: Type.ink3)
    static let dark = Look(ink: .white, hint: .white.opacity(0.7), cursor: .white)
  }
  static let font = Type.field(16)
  static let lineHeight = NSLayoutManager().defaultLineHeight(for: font).rounded(.up)

  var body: some View {
    if isPicture {
      Text(verbatim: text.isEmpty ? hint : text).font(Font(Self.font))
        .foregroundStyle(text.isEmpty ? look.hint : look.ink)
        .fixedSize(horizontal: false, vertical: true)
        .offset(y: -(window.board.fields[name]?.scrolled ?? 0))
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .modifier(LinesHigh(lines: lines))
    } else {
      let baseline = Self.font.ascender
      Field(box: self, board: window.board, pasteboard: window.tips.pasteboard).alignmentGuide(.firstTextBaseline) { _ in baseline }
    }
  }
}

/// In a picture: as tall as the field would be.
private struct LinesHigh: ViewModifier {
  let lines: ClosedRange<Int>
  func body(content: Content) -> some View {
    Between(least: height(lines.lowerBound), most: height(lines.upperBound)) { content }.clipped()
  }
  private func height(_ count: Int) -> CGFloat { TextBox.lineHeight * CGFloat(count) }

  private struct Between: Layout {
    let least: CGFloat
    let most: CGFloat
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) -> CGSize {
      let text = subviews[0].sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
      return CGSize(width: text.width, height: min(most, max(least, text.height)))
    }
    func placeSubviews(
      in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Void
    ) {
      subviews[0].place(at: bounds.origin, proposal: ProposedViewSize(width: bounds.width, height: nil))
    }
  }
}

private struct Field: NSViewRepresentable {
  let box: TextBox
  let board: Board
  let pasteboard: NSPasteboard

  func makeCoordinator() -> Writer { Writer(self) }

  func makeNSView(context: Context) -> FieldScroller {
    let scroller = FieldScroller(writer: context.coordinator)
    scroller.replace(with: box.text)
    return scroller
  }

  func updateNSView(_ scroller: FieldScroller, context: Context) {
    let writer = context.coordinator
    writer.box = self
    let field = scroller.field
    field.hint = box.hint
    field.pasteboard = pasteboard
    field.setLook(box.look)
    // Not while letters are put together, which the text doesn't hold yet.
    if field.string != box.text, !field.hasMarkedText() { scroller.replace(with: box.text) }
    if writer.calls != box.calls {
      writer.calls = box.calls
      scroller.wantsCursor = true
      // Not while SwiftUI updates: the board is told of it.
      Task { scroller.takeCursor() }
    }
  }

  func sizeThatFits(_ proposal: ProposedViewSize, nsView: FieldScroller, context: Context) -> CGSize? {
    let width = proposal.width ?? 200
    let height = nsView.height(at: width)
    let line = TextBox.lineHeight
    return CGSize(
      width: width,
      height: min(line * CGFloat(box.lines.upperBound), max(line * CGFloat(box.lines.lowerBound), height)))
  }

  static func dismantleNSView(_ scroller: FieldScroller, coordinator: Writer) { scroller.end() }
}

/// Passes on what you write, and where the cursor is.
private final class Writer: NSObject, NSTextViewDelegate {
  var box: Field
  var calls = 0
  /// Its own, so that one field's Undo never changes another's text.
  let undo = UndoManager()

  init(_ box: Field) { self.box = box }

  func textDidChange(_ notification: Notification) {
    guard let field = notification.object as? NSTextView else { return }
    (field.enclosingScrollView as? FieldScroller)?.textChanged()
    field.needsDisplay = true  // the hint
    if !field.hasMarkedText(), box.box.text != field.string { box.box.text = field.string }
  }
  func undoManager(for view: NSTextView) -> UndoManager? { undo }

  var place: FieldPlace? {
    get { box.board.fields[box.box.name] }
    set { box.board.fields[box.box.name] = newValue }
  }
}

/// The scroll view around a text you write.
final class FieldScroller: NSScrollView {
  let field = FieldText(usingTextLayoutManager: false)
  private weak var writer: Writer?
  fileprivate var wantsCursor = false
  /// Its place is known, and from now on kept.
  private var isPlaced = false
  /// The next layout brings the line you write into sight.
  private var followsCursor = false
  private var known: (width: CGFloat, text: String, height: CGFloat)?

  fileprivate init(writer: Writer) {
    self.writer = writer
    super.init(frame: .zero)
    drawsBackground = false
    borderType = .noBorder
    hasVerticalScroller = true
    scrollerStyle = .overlay
    autohidesScrollers = true
    verticalScrollElasticity = .none
    horizontalScrollElasticity = .none
    field.setUp()
    field.delegate = writer
    field.onCursor = { [weak writer] in writer?.box.box.onCursor($0) }
    field.onClick = { [weak writer] in writer?.box.box.onClick() }
    field.onPictures = { [weak writer] in writer?.box.box.onPictures($0) }
    documentView = field
    contentView.postsBoundsChangedNotifications = true
    let center = NotificationCenter.default
    center.addObserver(
      self, selector: #selector(keepPlace), name: NSView.boundsDidChangeNotification,
      object: contentView)
    center.addObserver(
      self, selector: #selector(keepPlace), name: NSTextView.didChangeSelectionNotification,
      object: field)
  }
  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

  func end() {
    isPlaced = false
    NotificationCenter.default.removeObserver(self)
    field.onCursor = { _ in }
  }

  /// The text was changed from outside: it was sent, or another card is shown.
  func replace(with text: String) {
    field.string = text
    field.setSelectedRange(NSRange(location: (text as NSString).length, length: 0))
    field.undoManager?.removeAllActions()
    field.needsDisplay = true
    invalidateIntrinsicContentSize()
    needsLayout = true
  }

  /// You wrote something. Once the box is as tall as it gets, its size stays the
  /// same, so nothing else would lay out the text that has grown in it.
  func textChanged() {
    invalidateIntrinsicContentSize()
    followsCursor = true
    needsLayout = true
  }

  func height(at width: CGFloat) -> CGFloat {
    // SwiftUI asks how narrow and how wide it could get.
    guard width > 1, width < 10_000 else { return 0 }
    if let known, known.width == width, known.text == field.string { return known.height }
    let height = field.height(at: width)
    known = (width, field.string, height)
    return height
  }

  override func layout() {
    super.layout()
    let height = max(contentSize.height, height(at: contentSize.width))
    let size = NSSize(width: contentSize.width, height: height)
    if field.frame.size != size { field.setFrameSize(size) }
    guard window != nil, size.width > 1, contentSize.height > 1 else { return }
    if isPlaced {
      // It has grown with its text, so nothing of that need be hidden.
      scroll(to: contentView.bounds.minY)
    } else {
      if let place = writer?.place {
        let end = (field.string as NSString).length
        let cursor = place.cursor.clamped(to: 0..<end)
        field.setSelectedRange(NSRange(location: min(place.cursor.lowerBound, end), length: cursor.count))
        scroll(to: place.scrolled)
      }
      isPlaced = true
      if wantsCursor { Task { takeCursor() } }
    }
    if followsCursor {
      followsCursor = false
      let (seen, line) = (contentView.bounds, cursorLine)
      if line.maxY > seen.maxY { scroll(to: line.maxY - seen.height) }
      if line.minY < seen.minY { scroll(to: line.minY) }
    }
  }

  private func scroll(to y: CGFloat) {
    let top = min(max(0, y), max(0, field.frame.height - contentSize.height))
    guard abs(top - contentView.bounds.minY) > 0.5 else { return }
    contentView.scroll(to: NSPoint(x: 0, y: top))
    reflectScrolledClipView(contentView)
  }

  @objc private func keepPlace() {
    guard isPlaced, window != nil else { return }
    let selected = field.selectedRange()
    writer?.place = FieldPlace(
      cursor: selected.location..<(selected.location + selected.length),
      scrolled: contentView.bounds.minY)
  }

  /// Once it lies in the window; the cursor is where you left it.
  fileprivate func takeCursor() {
    guard wantsCursor, isPlaced, let window else { return }
    wantsCursor = false
    if window.firstResponder !== field { window.makeFirstResponder(field) }
  }

  /// The line the cursor is in, or where the selection ends.
  private var cursorLine: NSRect {
    guard let layout = field.layoutManager, let container = field.textContainer else { return .zero }
    layout.ensureLayout(for: container)
    let end = NSMaxRange(field.selectedRange())
    let length = (field.string as NSString).length
    if end == length, layout.extraLineFragmentTextContainer != nil { return layout.extraLineFragmentRect }
    guard length > 0 else { return .zero }
    let glyph = layout.glyphIndexForCharacter(at: min(end, length - 1))
    return layout.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
  }

  /// How much of the cursor's line lies over or under what can be seen.
  var cursorOutOfSight: CGFloat {
    let seen = contentView.bounds
    let line = cursorLine
    return max(0, seen.minY - line.minY, line.maxY - seen.maxY)
  }

  var canScroll: Bool { field.frame.height - contentSize.height > 1 }

  /// A text that is all in sight leaves the wheel to the card around it.
  override func scrollWheel(with event: NSEvent) {
    if canScroll { super.scrollWheel(with: event) } else { nextResponder?.scrollWheel(with: event) }
  }
}

final class FieldText: NSTextView {
  var hint = "" {
    didSet {
      guard hint != oldValue else { return }
      setAccessibilityPlaceholderValue(hint)
      setAccessibilityLabel(hint)
      needsDisplay = true
    }
  }
  fileprivate var onCursor: (Bool) -> Void = { _ in }
  fileprivate var onClick: () -> Void = {}
  fileprivate var onPictures: ([PastedPicture]) -> Void = { _ in }
  /// The app's own check has another one: the real one belongs to the person.
  fileprivate(set) var pasteboard = NSPasteboard.general
  private var look: TextBox.Look?
  private var hintColour = NSColor.secondaryLabelColor

  fileprivate func setUp() {
    drawsBackground = false
    isRichText = false
    importsGraphics = false
    allowsUndo = true
    // As in macOS' own text fields.
    isAutomaticQuoteSubstitutionEnabled = false
    isAutomaticDashSubstitutionEnabled = false
    isContinuousSpellCheckingEnabled = false
    font = TextBox.font
    textContainerInset = .zero
    textContainer?.lineFragmentPadding = 0
    textContainer?.widthTracksTextView = false
    isVerticallyResizable = false
    isHorizontallyResizable = false
  }

  fileprivate func setLook(_ look: TextBox.Look) {
    guard look != self.look else { return }
    self.look = look
    textColor = NSColor(look.ink)
    typingAttributes = [.font: TextBox.font, .foregroundColor: NSColor(look.ink)]
    hintColour = NSColor(look.hint)
    if let cursor = look.cursor {
      insertionPointColor = cursor
      selectedTextAttributes = [.backgroundColor: cursor.withAlphaComponent(0.3)]
    }
  }

  fileprivate func height(at width: CGFloat) -> CGFloat {
    guard let textContainer, let layoutManager else { return 0 }
    if textContainer.size.width != width {
      textContainer.size = NSSize(width: width, height: .greatestFiniteMagnitude)
    }
    layoutManager.ensureLayout(for: textContainer)
    return layoutManager.usedRect(for: textContainer).height.rounded(.up)
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    guard string.isEmpty else { return }
    (hint as NSString).draw(
      in: bounds, withAttributes: [.font: TextBox.font, .foregroundColor: hintColour])
  }

  override func mouseDown(with event: NSEvent) {
    onClick()
    super.mouseDown(with: event)
  }

  override func becomeFirstResponder() -> Bool {
    guard super.becomeFirstResponder() else { return false }
    onCursor(true)
    return true
  }

  override func resignFirstResponder() -> Bool {
    // Letters that are still being put together count as written.
    if hasMarkedText() {
      unmarkText()
      didChangeText()
    }
    guard super.resignFirstResponder() else { return false }
    onCursor(false)
    return true
  }

  // MARK: pictures

  override func paste(_ sender: Any?) {
    let pictures = pasteboard.pictures
    if !pictures.isEmpty {
      onPictures(pictures)
    } else if pasteboard.name == .general {
      super.paste(sender)
    } else {
      _ = readSelection(from: pasteboard, type: .string)
    }
  }

  /// A field for plain text would not even try to paste a picture.
  override func validateUserInterfaceItem(_ item: any NSValidatedUserInterfaceItem) -> Bool {
    if item.action == #selector(paste(_:)), isEditable, pasteboard.mayHoldPictures { return true }
    return super.validateUserInterfaceItem(item)
  }

  // Tab leads on, as in any text field.
  override func insertTab(_ sender: Any?) { window?.selectNextKeyView(self) }
  override func insertBacktab(_ sender: Any?) { window?.selectPreviousKeyView(self) }
}
