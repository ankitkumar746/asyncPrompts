import AppKit
import DeskCore
import SwiftUI

/// The glass bar: the project or all of them, the priorities to show, the stack or the list,
/// light or dark cards, and Quit.
struct Bar: View {
  let desk: Desk
  let width: CGFloat
  @Environment(WindowParts.self) private var window

  var body: some View {
    HStack(spacing: 12) {
      Text(verbatim: "asyncPrompts").font(Type.serif(20, 500, italic: true)).fixedSize()
      ProjectButton(desk: desk)
      Spacer(minLength: 0)
      HStack(spacing: 0) {
        all
        Color.white.opacity(0.24).frame(width: 1, height: 16).padding(.horizontal, 3)
        ForEach([1, 2, 3], id: \.self, content: priority)
        Color.white.opacity(0.24).frame(width: 1, height: 16).padding(.horizontal, 3)
        priority(Desk.later)
        priority(Desk.review)
      }
      .padding(2).overlay(Capsule().stroke(.white.opacity(0.24)))
      HStack(spacing: 0) {
        arrangement("Stack", .stack)
        arrangement("All cards", .all)
      }
      .padding(2).overlay(Capsule().stroke(.white.opacity(0.24)))
      HStack(spacing: 0) {
        icon(window.isDark ? "sun.max" : "moon") {
          window.chooseShade(.other(than: window.isDark))
        }
        .spot(.info(.shade), in: window)
        .accessibilityLabel(window.isDark ? "Light cards" : "Dark cards")
        icon("power") { NSApp.terminate(nil) }
          .spot(.info(.quit), in: window).accessibilityLabel("Quit")
      }
    }
    .foregroundStyle(.white).padding(.leading, 18).padding(.trailing, 8)
    .frame(width: width, height: 52).background(Glass())
  }

  /// Goes with the priorities: their cards from every project.
  private var all: some View {
    pill("All", isOn: window.visit.showsAll) { window.showAll(!window.visit.showsAll) }
      .spot(.info(.all), in: window).accessibilityLabel("Cards from all projects")
  }

  private func priority(_ level: Int) -> some View {
    let isOn = desk.filter.contains(level)
    let (name, count) =
      switch level {
      case Desk.later: ("Later", desk.putAside.count)
      case Desk.review: ("Review", desk.toReview.count)
      default: ("P\(level)", 0)
      }
    let words = InfoSpot.priority(level).words
    return pill(count > 0 ? "\(name) \(count)" : name, isOn: isOn) {
      desk.filter.formSymmetricDifference([level])
    }
    .spot(.info(.priority(level)), in: window)
    .accessibilityLabel(
      level < 0
        ? "\(words.prefix(1))\(words.dropFirst().lowercased()): \(count) \(count == 1 ? "card" : "cards")"
        : "Only \(words.lowercased())")
  }

  private func arrangement(_ label: String, _ arrangement: Arrangement) -> some View {
    pill(label, isOn: window.board.arrangement == arrangement) { window.show(arrangement) }
  }

  private func icon(_ name: String, press: @escaping () -> Void) -> some View {
    Button(action: press) {
      Image(systemName: name).font(.system(size: 14, weight: .semibold))
        .frame(width: 32, height: 32).contentShape(.circle)
    }
  }

  private func pill(_ label: String, isOn: Bool, press: @escaping () -> Void) -> some View {
    Button(action: press) {
      Text(verbatim: label).font(Type.ui(13, 600)).fixedSize()
        .foregroundStyle(isOn ? Type.deepBlue : .white)
        .padding(.horizontal, 10).padding(.vertical, 5)
        .background(isOn ? Color.white.opacity(0.92) : .clear, in: .capsule)
        .contentShape(.capsule)
    }
    .accessibilityAddTraits(isOn ? .isSelected : [])
  }
}

/// The project's name; a press lists them all.
private struct ProjectButton: View {
  let desk: Desk
  @Environment(WindowParts.self) private var window

  private var name: String {
    if window.visit.showsAll { return "All projects" }
    return desk.projects.first { $0.key == desk.current }?.name ?? "No project"
  }

  var body: some View {
    Button {
      window.choose()
    } label: {
      label
    }
    .spot(.info(.project), in: window)
    .accessibilityLabel(Text(verbatim: "Project \(name)"))
  }

  private var label: some View {
    HStack(spacing: 8) {
      Image(systemName: "folder")
      Text(verbatim: name).font(Type.mono(14)).lineLimit(1).truncationMode(.middle)
      Image(systemName: "chevron.down").font(.system(size: 9, weight: .bold))
    }
    .padding(.horizontal, 12).padding(.vertical, 7)
    .background(.white.opacity(0.14), in: .capsule).contentShape(.capsule)
  }
}
