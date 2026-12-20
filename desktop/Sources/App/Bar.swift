import AppKit
import DeskCore
import SwiftUI

/// The glass bar: the project, the priorities to show, the stack or the list, and Quit.
struct Bar: View {
  let desk: Desk
  let width: CGFloat
  @Environment(WindowParts.self) private var window

  var body: some View {
    HStack(spacing: 12) {
      Text(verbatim: "asyncPrompts").font(Type.serif(20, 500, italic: true)).fixedSize()
      ProjectButton(desk: desk)
      Spacer(minLength: 0)
      HStack(spacing: 0) { ForEach(1...3, id: \.self, content: priority) }
        .padding(2).overlay(Capsule().stroke(.white.opacity(0.24)))
      HStack(spacing: 0) {
        arrangement("Stack", .stack)
        arrangement("All cards", .all)
      }
      .padding(2).overlay(Capsule().stroke(.white.opacity(0.24)))
      Button {
        NSApp.terminate(nil)
      } label: {
        Image(systemName: "power").font(.system(size: 14, weight: .semibold))
          .frame(width: 32, height: 32).contentShape(.circle)
      }
      .help("Quit asyncPrompts on the desktop (⌘Q)").accessibilityLabel("Quit")
    }
    .foregroundStyle(.white).padding(.leading, 18).padding(.trailing, 8)
    .frame(width: width, height: 52).background(Glass())
  }

  private func priority(_ level: Int) -> some View {
    let isOn = desk.filter.contains(level)
    return pill("P\(level)", isOn: isOn) { desk.filter.formSymmetricDifference([level]) }
      .accessibilityLabel("Only \(Tags.meaning(of: level))")
  }

  private func arrangement(_ label: String, _ arrangement: Arrangement) -> some View {
    pill(label, isOn: window.board.arrangement == arrangement) { window.show(arrangement) }
  }

  private func pill(_ label: String, isOn: Bool, press: @escaping () -> Void) -> some View {
    Button(action: press) {
      Text(verbatim: label).font(Type.ui(13, 600)).fixedSize()
        .foregroundStyle(isOn ? Type.blue : .white)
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
  @Environment(\.isPicture) private var isPicture

  private var name: String { desk.projects.first { $0.key == desk.current }?.name ?? "No project" }

  var body: some View {
    if isPicture {
      label
    } else {
      Menu {
        ForEach(desk.projects, id: \.key) { project in
          Button {
            window.show(project.key)
          } label: {
            if project.key == desk.current { Image(systemName: "checkmark") }
            Text(verbatim: project.needs > 0 ? "\(project.name) (\(project.needs))" : project.name)
            Text(verbatim: project.path)
          }
        }
      } label: {
        label
      }
      .menuStyle(.button).menuIndicator(.hidden)
      .accessibilityLabel(Text(verbatim: "Project \(name)"))
    }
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
