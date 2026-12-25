import DeskCore
import SwiftUI

/// Every project and how many of its cards wait, above everything else in the
/// window. A press shows that one; a press beside it closes the list.
struct ProjectMenu: View {
  let desk: Desk
  let size: CGSize
  let floor: CGFloat
  @Environment(WindowParts.self) private var window
  @Environment(\.isPicture) private var isPicture

  private static let row: CGFloat = 52
  private static let width: CGFloat = 340

  var body: some View {
    let place = window.places[.info(.project)] ?? .zero
    let top = place.maxY + 12
    let height = CGFloat(desk.projects.count) * (Self.row + 2) + 10
    ZStack(alignment: .topLeading) {
      Color.black.opacity(0.001).onTapGesture { window.isChoosing = false }
        .accessibilityHidden(true)
      Group {
        if isPicture { rows } else { ScrollView { rows } }
      }
      .frame(width: Self.width, height: min(height, max(Self.row, size.height - floor - top - 60)))
      .foregroundStyle(Type.ink)
      .background(
        RoundedRectangle(cornerRadius: 12)
          .fill(Type.paper.shadow(.drop(color: .black.opacity(0.45), radius: 24, y: 14)))
          .edged(12)
      )
      .offset(x: place.minX, y: top)
      .accessibilityElement(children: .contain).accessibilityLabel("Projects")
      .accessibilityAddTraits(.isModal)
    }
  }

  private var rows: some View {
    VStack(spacing: 2) { ForEach(desk.projects, id: \.key, content: row) }.padding(6)
  }

  private func state(of project: ProjectSummary) -> String {
    project.unreadable ? "can't be read" : "up to date"
  }

  private func row(_ project: ProjectSummary) -> some View {
    let isOn = project.key == desk.current
    return Button {
      window.isChoosing = false
      window.show(project.key)
    } label: {
      HStack(spacing: 10) {
        VStack(alignment: .leading, spacing: 1) {
          Text(verbatim: project.name).font(Type.ui(15, 600))
          Text(verbatim: project.path).font(Type.ui(12.5)).foregroundStyle(Type.ink3)
            .truncationMode(.head)
        }
        .lineLimit(1)
        Spacer(minLength: 0)
        if project.needs > 0 {
          Text(verbatim: "\(project.needs)").font(Type.ui(12.5, 600)).foregroundStyle(Type.onBlue)
            .padding(.horizontal, 6).frame(minWidth: 24, minHeight: 24)
            .background(Type.blue, in: .capsule)
        } else {
          Text(verbatim: state(of: project)).font(Type.ui(12.5))
            .foregroundStyle(Type.ink3).fixedSize()
        }
      }
      .padding(.horizontal, 12).frame(height: Self.row)
      .background(isOn ? Type.field : .clear, in: .rect(cornerRadius: 8)).contentShape(.rect)
    }
    .accessibilityLabel(
      Text(
        verbatim: project.needs > 0
          ? "\(project.name), \(project.needs) waiting for you"
          : "\(project.name), \(state(of: project))")
    )
    .accessibilityAddTraits(isOn ? .isSelected : [])
  }
}
