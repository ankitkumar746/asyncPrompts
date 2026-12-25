import DeskCore
import SwiftUI

/// The cards that wait for you, one in front of the others.
struct StackView: View {
  let desk: Desk
  let width: CGFloat
  @Environment(WindowParts.self) private var window
  @Environment(\.isPicture) private var isPicture

  var body: some View {
    let slots = window.old ?? window.board.slots
    let behind = slots.dropFirst()
    ZStack(alignment: .top) {
      ZStack(alignment: .top) {
        ForEach(behind, id: \.item.id) { slot in
          CardBehind(slot: slot, width: width)
            .scaleEffect(slot.scale, anchor: .top).offset(y: slot.y).zIndex(slot.z)
            .transition(.opacity)
        }
      }
      // While the stack turns, pictures show it; this is for cards that come
      // and go behind the one in front.
      .animation(
        window.isMoving || window.isCalm()
          ? nil : .timingCurve(0.22, 0.8, 0.26, 1, duration: Motion.flipTime),
        value: behind.map { [$0.item.id, "\($0.role)"] })
      .accessibilityHidden(true)
      if let front = slots.first, front.item.id == window.board.big?.id {
        // Shown big instead: two of one card would take twice the memory.
        Color.clear.frame(maxHeight: window.places[.front]?.height)
      } else if let front = slots.first {
        CardBody(desk: desk, item: front.item, style: .front(room: nil))
          .background(
            Type.paper.shadow(.drop(color: .black.opacity(0.4), radius: 24, y: 14)),
            in: .rect(cornerRadius: 16)
          )
          .edged(16)
          .spot(.front, in: window).id(front.item.id).transition(.opacity)
      }
      if !behind.isEmpty { OtherCards() }
    }
    .frame(width: width).frame(maxHeight: .infinity, alignment: .top)
    .coordinateSpace(.named(ListView.space))
    .modifier(HiddenWhileMoving())
    .spot(.stack, in: window)
    .onChange(of: slots.first.map { Front($0.item) }, initial: true) {
      if !isPicture { window.moves.rearranged(at: .now) }
    }
  }
}

/// The front card has other buttons than a moment ago, or may have, when this
/// changes: you can't have read what they answer.
private struct Front: Equatable {
  var id: String
  var isBrief: Bool
  var version: Int
  init(_ item: Item) { (id, isBrief, version) = (item.id, item.isBrief, item.version) }
}

/// Its own view, so that the cards aren't laid out again for this.
private struct HiddenWhileMoving: ViewModifier {
  @Environment(WindowParts.self) private var window
  func body(content: Content) -> some View { content.opacity(window.isMoving ? 0 : 1) }
}

/// A card behind is only paper and, at most, one line. A press brings it forward.
private struct CardBehind: View {
  let slot: Slot
  let width: CGFloat
  @Environment(WindowParts.self) private var window

  var body: some View {
    ZStack(alignment: .topLeading) {
      RoundedRectangle(cornerRadius: 12)
        .fill(
          (slot.role == .edge ? Type.sunken : Type.paper)
            .shadow(.drop(color: .black.opacity(0.16), radius: 4))
        )
        .edged(12)
      if slot.role == .line {
        CardLine(item: slot.item, from: window.board.desk.projectName(of: slot.item.id), width: width).modifier(OnScreen(id: slot.item.id))
          .transition(.opacity)
      }
    }
    .frame(width: width, height: Sheet.behind)
    .contentShape(.rect).onTapGesture { window.bring(slot.item.id) }
  }
}

/// What can be read of a card behind.
struct CardLine: View {
  let item: Item
  /// Its project, while every one is shown.
  let from: String?
  let width: CGFloat

  var body: some View {
    HStack {
      if let from { Text(verbatim: from).font(Type.mono(12)).foregroundStyle(Type.ink3).lineLimit(1) }
      Text(verbatim: item.shownTitle).lineLimit(1)
      Spacer()
      if item.isNewFromClaude { Text(verbatim: item.standing).foregroundStyle(Type.blue) }
    }
    .font(Type.ui(13, 500)).foregroundStyle(Type.ink2)
    .padding(.horizontal, 24).frame(width: width, height: 25)
  }
}

/// For VoiceOver: the cards behind as one thing, which says how many there are.
private struct OtherCards: View {
  @Environment(WindowParts.self) private var window

  var body: some View {
    let count = window.board.behind
    Color.clear.frame(height: 1).offset(y: -20).allowsHitTesting(false)
      .accessibilityElement()
      .accessibilityLabel(count == 1 ? "1 more card" : "\(count) more cards")
      .accessibilityAction(named: "Next card") { window.flip(next: true) }
      .accessibilityAction(named: "Previous card") { window.flip(next: false) }
  }
}
