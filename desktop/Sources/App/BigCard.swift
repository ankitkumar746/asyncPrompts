import DeskCore
import SwiftUI

/// The card you made big: nearly as large as the window, over everything else. Where
/// there is room, its answer has a strip of its own (`Wide`).
struct BigCard: View {
  let desk: Desk
  let size: CGSize
  /// Kept free at the bottom and at the left, for the Dock.
  let floor: CGFloat
  let left: CGFloat
  @Environment(WindowParts.self) private var window

  /// Narrower than this, it looks like a small card.
  private static let leastWide: CGFloat = 960
  private static let growth = Animation.timingCurve(0.22, 0.8, 0.26, 1, duration: 0.3)

  /// Above the keys, and as far from the edges as it can be told from a page.
  private func frame(isWide: Bool) -> CGRect {
    let most = min(size.width - 2 * max(left + 16, size.width * 0.05), 1500)
    let width = isWide ? most : min(most, 900)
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
        let isWide =
          big.status != .resolved && frame(isWide: true).width >= Self.leastWide
        let frame = frame(isWide: isWide)
        Group {
          if isWide {
            Wide(desk: desk, item: big, size: frame.size)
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

/// The text, and on a darker strip the answer: below it, or at its right.
private struct Wide: View {
  let desk: Desk
  let item: Item
  let size: CGSize
  @Environment(WindowParts.self) private var window

  var body: some View {
    Group {
      if window.board.answerPlace == .right {
        HStack(spacing: 0) {
          words {
            Tags(item: item)
            title
          }
          .padding(.bottom, 22)
          VStack(alignment: .leading, spacing: 0) {
            corner.modifier(HeadingArea(id: item.id))
            if !item.isBrief {
              Text("Your answer").font(Type.ui(13.5, 500)).foregroundStyle(Type.ink3)
                .padding(.top, 18).padding(.bottom, 8)
              AnswerArea(desk: desk, item: item, style: .beside)
            }
          }
          .frame(maxHeight: .infinity, alignment: .top)
          .padding(.horizontal, 28).padding(.vertical, 26)
          .frame(width: min(420, size.width * 0.34))
          .background(Type.field.allowsHitTesting(false))
          .overlay(alignment: .leading) { Type.rule.frame(width: 1) }
        }
      } else {
        VStack(spacing: 0) {
          words {
            HStack(spacing: 8) {
              Tags(item: item)
              corner
            }
            title
          }
          .padding(.bottom, 14)
          if !item.isBrief {
            AnswerArea(desk: desk, item: item, style: .under(room: size.height * 0.5))
              .padding(.horizontal, 44).padding(.top, 16).padding(.bottom, 24)
              .frame(maxWidth: .infinity).background(Type.field.allowsHitTesting(false))
              .overlay(alignment: .top) { Type.rule.frame(height: 1) }
              .layoutPriority(1)  // the text gets what is left
          }
        }
      }
    }
    .foregroundStyle(Type.ink)
    .environment(\.openURL, window.openLink(from: item.id))
    .accessibilityElement(children: .contain).accessibilityLabel(Text(verbatim: item.shownTitle))
    .modifier(OnScreen(id: item.id))
  }

  /// Everything but the answer.
  private func words(@ViewBuilder _ heading: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: 0) { heading() }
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
    .padding(.horizontal, 44).padding(.top, 26)
  }

  private var title: some View {
    Text(verbatim: item.shownTitle).font(Type.serif(36, 500)).textSelection(.enabled)
      .modifier(HeadingArea(id: item.id, isWords: true))
      .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
      .padding(.top, 10).padding(.bottom, 8)
  }

  /// What stands at the upper right.
  private var corner: some View {
    HStack(spacing: 8) {
      Spacer()
      Text(verbatim: item.standing).font(Type.ui(13)).foregroundStyle(Type.ink3)
      CardTime(item: item, isBig: true)
      PlaceButton()
      SizeButton(item: item)
    }
  }
}

/// Moves the answer to the right of the text, or below it again.
private struct PlaceButton: View {
  @Environment(WindowParts.self) private var window

  var body: some View {
    let isRight = window.board.answerPlace == .right
    let words = isRight ? "Put the answer below the text" : "Put the answer at the right"
    Button {
      window.moveAnswer()
    } label: {
      Image(systemName: "rectangle.righthalf.inset.filled").modifier(TopIcon(isOn: isRight))
    }
    .help("\(words), on every big card").accessibilityLabel(Text(verbatim: words))
  }
}
