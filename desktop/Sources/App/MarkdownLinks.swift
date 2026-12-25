import DeskCore
import SwiftUI

/// Marks the words of a link, to find where they were drawn.
private struct LinkMark: TextAttribute {
  let link: LinkAddress
}

extension [LinkPart] {
  /// The parts as one text, each link with its mark. SwiftUI itself knows of no links
  /// in it: it would open them without asking `PointedLink`.
  func drawn(_ style: MarkdownWords.Style) -> Text {
    Self.joined(
      map { part in
        var words = part.text.dressed(style)
        words.link = nil
        guard let link = part.link else { return Text(words) }
        words.swiftUI.foregroundColor = Type.blue
        return Text(words).customAttribute(LinkMark(link: link))
      }[...])
  }

  /// Two by two, because SwiftUI shows nothing at all when some hundred are joined at once.
  private static func joined(_ texts: ArraySlice<Text>) -> Text {
    guard texts.count > 1 else { return texts.first ?? Text(verbatim: "") }
    let middle = texts.startIndex + texts.count / 2
    return Text("\(joined(texts[..<middle]))\(joined(texts[middle...]))")
  }
}

/// The whole text, then each link by itself, so that VoiceOver can open it. All in
/// one place, because VoiceOver goes by place.
struct SpokenWords: View {
  let parts: [LinkPart]
  let style: MarkdownWords.Style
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

/// A text with links: says where the one under the pointer leads (`linkTips`).
struct LinkedWords: View {
  let parts: [LinkPart]
  let style: MarkdownWords.Style
  private let pointed = State<PointedLink.Area?>(initialValue: nil)
  @Environment(\.isPicture) private var isPicture
  @Environment(\.openURL) private var openURL

  init(parts: [LinkPart], style: MarkdownWords.Style) {
    self.parts = parts
    self.style = style
  }

  var body: some View {
    parts.drawn(style).styled(style)
      .overlayPreferenceValue(Text.LayoutKey.self) { layouts in
        if !isPicture {
          GeometryReader { space in
            let areas = Self.areas(in: layouts, space)
            let box = PointedLink.box(for: pointed.wrappedValue, in: areas)
            LinkPointer(areas: areas, box: box, place: space.frame(in: .global).origin) {
              pointed.wrappedValue = $0
            } onClick: {
              openURL($0.url)
            }
            if let box {
              Color.clear.allowsHitTesting(false)
                .anchorPreference(key: LinkTip.self, value: .rect(box.rect)) {
                  LinkTip.Pointed(link: box.link, place: $0)
                }
            }
          }
        }
      }
      .accessibilityRepresentation { SpokenWords(parts: parts, style: style) }
  }

  private static func areas(in layouts: Text.LayoutKey.Value, _ space: GeometryProxy)
    -> [PointedLink.Area]
  {
    layouts.flatMap { text in
      let origin = space[text.origin]
      return text.layout.flatMap { line in
        line.compactMap { run in
          run[LinkMark.self].map {
            let rect = run.typographicBounds.rect
            return PointedLink.Area(link: $0.link, rect: rect.offsetBy(dx: origin.x, dy: origin.y))
          }
        }
      }
    }
  }
}

/// Lies over the links of a text: tells which one is under the pointer, also while
/// another app is in front, and takes the clicks on them. All other clicks go through
/// to the text.
private struct LinkPointer: NSViewRepresentable {
  let areas: [PointedLink.Area]
  /// What the box names now.
  let box: PointedLink.Area?
  /// Where the text is in the window. Only here so that scrolling updates the view,
  /// because then another link can be under the pointer.
  let place: CGPoint
  let onPoint: (PointedLink.Area?) -> Void
  let onClick: (LinkAddress) -> Void

  final class Tracker: NSView {
    /// All are asked together: a text that comes, goes or fades can cover another one.
    private static let all = NSHashTable<Tracker>.weakObjects()
    private static var isLooking = false

    private var state = PointedLink()
    private var pointed: PointedLink.Area?
    private var hiding: NSKeyValueObservation?
    var onPoint: ((PointedLink.Area?) -> Void)?
    var onClick: ((LinkAddress) -> Void)?

    func draw(_ areas: [PointedLink.Area], box: PointedLink.Area?) {
      if areas != state.areas { window?.invalidateCursorRects(for: self) }
      state.draw(areas, box: box)
      lookAgain()
    }

    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? {
      state.area(at: convert(point, from: superview)) == nil ? nil : self
    }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
      state.press(at: convert(event.locationInWindow, from: nil))
      lookAgain()
    }
    override func mouseUp(with event: NSEvent) {
      if let link = state.release(at: convert(event.locationInWindow, from: nil)) { onClick?(link) }
    }

    override func resetCursorRects() {
      for area in state.areas { addCursorRect(area.rect, cursor: .pointingHand) }
    }
    override func updateTrackingAreas() {
      super.updateTrackingAreas()
      trackingAreas.forEach(removeTrackingArea)
      addTrackingArea(
        NSTrackingArea(
          rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeAlways, .inVisibleRect],
          owner: self))
    }
    override func mouseEntered(with event: NSEvent) { look(at: event.locationInWindow) }
    override func mouseMoved(with event: NSEvent) { look(at: event.locationInWindow) }
    override func mouseExited(with event: NSEvent) { look(at: nil) }

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      Self.all.add(self)
      // The pointer may be elsewhere when a hidden window comes back.
      hiding = window?.observe(\.isVisible) { [weak self] _, _ in
        MainActor.assumeIsolated { self?.lookAgain() }
      }
      lookAgain()
    }

    /// For when something else than the pointer moved: no event tells of that. A moment
    /// later, when all views are in their places and may change again.
    private func lookAgain() {
      guard !Self.isLooking else { return }
      Self.isLooking = true
      DispatchQueue.main.async {
        Self.isLooking = false
        for tracker in Self.all.allObjects {
          let window = tracker.window.flatMap { $0.isVisible ? $0 : nil }
          tracker.look(at: window?.mouseLocationOutsideOfEventStream)
        }
      }
    }

    /// `place` is in the window; nil when the pointer is elsewhere.
    private func look(at place: NSPoint?) {
      let area = place.flatMap { place in
        state.area(at: convert(place, from: nil)) { isOnTop(at: place) }
      }
      guard area != pointed else { return }
      pointed = area
      onPoint?(area)
    }

    /// Whether a click there comes here, and not to a text that lies over this one.
    private func isOnTop(at place: NSPoint) -> Bool {
      guard let content = window?.contentView else { return false }
      return content.hitTest(content.superview?.convert(place, from: nil) ?? place) === self
    }
  }

  func makeNSView(context: Context) -> Tracker { Tracker() }
  func updateNSView(_ view: Tracker, context: Context) {
    view.onPoint = onPoint
    view.onClick = onClick
    view.draw(areas, box: box)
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
  var hasLinkTips: Bool {
    get { self[HasLinkTipsKey.self] }
    set { self[HasLinkTipsKey.self] = newValue }
  }
}

extension View {
  /// Shows the real address of the link under the pointer, over everything in this
  /// view. Put it on the whole window's content: without it each `MarkdownView` does
  /// this for itself, where a scroll view around it can cut the box off. `onChange`
  /// hears which link the box names.
  func linkTips(onChange: @escaping (LinkAddress?) -> Void = { _ in }) -> some View {
    environment(\.hasLinkTips, true)
      .overlayPreferenceValue(LinkTip.self) { tip in
        GeometryReader { space in
          if let tip {
            Beside(target: space[tip.place]) { LinkTipBox(link: tip.link) }
          }
        }
        .allowsHitTesting(false).accessibilityHidden(true)
        .onChange(of: tip?.link) { onChange($1) }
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
        .fill(Type.paper.shadow(.drop(color: .black.opacity(0.4), radius: 12, y: 5)))
    )
    .edged(9)
  }
}
