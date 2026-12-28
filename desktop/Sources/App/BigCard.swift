import DeskCore
import SwiftUI

/// The card you made big: nearly as large as the window, over everything else. Where
/// there is room, it is answered beside its text.
struct BigCard: View {
  let desk: Desk
  let size: CGSize
  /// Kept free at the bottom and at the left, for the Dock.
  let floor: CGFloat
  let left: CGFloat
  @Environment(WindowParts.self) private var window

  /// Narrower than this, the answer goes below the text, as on a small card.
  private static let leastBeside: CGFloat = 960
  private static let growth = Animation.timingCurve(0.22, 0.8, 0.26, 1, duration: 0.3)

  /// Above the keys, and as far from the edges as it can be told from a page.
  private func frame(isBeside: Bool) -> CGRect {
    let most = min(size.width - 2 * max(left + 16, size.width * 0.05), 1500)
    let width = isBeside ? most : min(most, 900)
    let top = size.height * 0.04
    let bottom = size.height - floor - Overlay.footHeight - 16
    return CGRect(x: (size.width - width) / 2, y: top, width: width, height: bottom - top)
  }

  var body: some View {
    let big = window.board.big
    ZStack(alignment: .topLeading) {
      if let big {
        Color.black.opacity(0.5).contentShape(.rect).onTapGesture { window.makeSmall() }
          .accessibilityHidden(true).transition(.opacity)
        // A closed card has nothing to answer.
        let isBeside =
          big.status != .resolved && frame(isBeside: true).width >= Self.leastBeside
        let frame = frame(isBeside: isBeside)
        Group {
          if isBeside {
            Beside(desk: desk, item: big, width: frame.width)
          } else {
            CardBody(desk: desk, item: big, style: .front(room: nil))
              .frame(maxHeight: .infinity, alignment: .top)
          }
        }
        .id(big.id)
        .frame(width: frame.width, height: frame.height)
        .modifier(EmptyPaper(id: big.id))
        .background(Type.paper).coordinateSpace(.named(ListView.space))
        .spot(.big, in: window)
        .transition(
          .modifier(
            active: Growth(done: 0, from: small, to: frame),
            identity: Growth(done: 1, from: small, to: frame))
        )
        .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
      }
    }
    .frame(width: size.width, height: size.height, alignment: .topLeading)
    .animation(window.isCalm() ? nil : Self.growth, value: big == nil)
  }

  /// Where the card lies among the others.
  private var small: CGRect? {
    guard window.board.arrangement != .stack else { return window.places[.front] }
    return window.board.big.flatMap { window.places[.card($0.id)] }
  }
}

/// Its paper grows out of the small card. What stands on it is laid out once, for
/// the whole size, so that this stays smooth.
private struct Growth: ViewModifier, Animatable {
  var done: CGFloat
  let from: CGRect?
  let to: CGRect

  var animatableData: CGFloat {
    get { done }
    set { done = newValue }
  }

  func body(content: Content) -> some View {
    let start = from ?? to
    func now(_ a: CGFloat, _ b: CGFloat) -> CGFloat { a + (b - a) * done }
    let place = CGRect(
      x: now(start.minX, to.minX), y: now(start.minY, to.minY),
      width: now(start.width, to.width), height: now(start.height, to.height))
    return content.offset(x: to.minX, y: to.minY)
      .mask(alignment: .topLeading) {
        RoundedRectangle(cornerRadius: 16).frame(width: place.width, height: place.height)
          .offset(x: place.minX, y: place.minY)
      }
      .background(alignment: .topLeading) {
        RoundedRectangle(cornerRadius: 16)
          .fill(Type.paper.shadow(.drop(color: .black.opacity(0.4), radius: 24, y: 14)))
          .frame(width: place.width, height: place.height)
          .offset(x: place.minX, y: place.minY)
      }
      .overlay(alignment: .topLeading) {
        Color.clear.edged(16).frame(width: place.width, height: place.height)
          .offset(x: place.minX, y: place.minY).allowsHitTesting(false)
      }
      .opacity(min(1, done * 4))
  }
}

/// The text at the left; at the right, on a darker strip, the answer.
private struct Beside: View {
  let desk: Desk
  let item: Item
  let width: CGFloat
  @Environment(WindowParts.self) private var window

  var body: some View {
    HStack(spacing: 0) {
      VStack(alignment: .leading, spacing: 0) {
        VStack(alignment: .leading, spacing: 0) {
          Tags(item: item)
          Text(verbatim: item.shownTitle).font(Type.serif(36, 500)).textSelection(.enabled)
            .modifier(HeadingArea(id: item.id, isWords: true))
            .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            .padding(.top, 10).padding(.bottom, 8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(HeadingArea(id: item.id))
        if let trouble = window.board.webTrouble[item.id] {
          Trouble(words: trouble).padding(.bottom, 8)
        }
        if item.isBrief {
          Loading(desk: desk, item: item)
        } else {
          Scroller(
            isFull: CardText.isLong(item, in: window),
            onScroll: { window.board.reads(item.id, $0) },
            keeper: window.keeper(of: item.id, .big), card: item.id
          ) {
            CardText(item: item)
          }
          .spot(.bigText, in: window)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      .padding(.horizontal, 44).padding(.top, 26).padding(.bottom, 22)
      VStack(alignment: .leading, spacing: 0) {
        HStack(spacing: 8) {
          Spacer()
          Text(verbatim: item.standing).font(Type.ui(13)).foregroundStyle(Type.ink3)
          CardTime(item: item, isBig: true)
          SizeButton(item: item)
        }
        .modifier(HeadingArea(id: item.id))
        if !item.isBrief {
          Text("Your answer").font(Type.ui(13.5, 500)).foregroundStyle(Type.ink3)
            .padding(.top, 18).padding(.bottom, 8)
          AnswerArea(desk: desk, item: item, style: .beside)
        }
      }
      .frame(maxHeight: .infinity, alignment: .top)
      .padding(.horizontal, 28).padding(.vertical, 26)
      .frame(width: min(420, width * 0.34)).background(Type.field.allowsHitTesting(false))
      .overlay(alignment: .leading) { Type.rule.frame(width: 1) }
    }
    .foregroundStyle(Type.ink)
    .environment(\.openURL, window.openLink(from: item.id))
    .accessibilityElement(children: .contain).accessibilityLabel(Text(verbatim: item.shownTitle))
    .modifier(OnScreen(id: item.id))
  }
}
