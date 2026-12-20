import DeskCore
import SwiftUI

// Stand-ins for MarkdownView.swift and Images.swift, which are written in
// another branch. This file is deleted when the two are joined.

struct MarkdownView: View {
  let blocks: [Block]
  let onDiagram: () -> Void
  init(_ source: String, onDiagram: @escaping () -> Void) {
    blocks = MarkdownBlocks.parse(source)
    self.onDiagram = onDiagram
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 11) {
      ForEach(blocks.indices, id: \.self) { index in
        switch blocks[index] {
        case .text(let text), .quote(let text): Text(String(text.characters))
        case .heading(_, let text): Text(String(text.characters)).font(Type.serif(20, 600))
        case .item(let marker, let depth, let text):
          Text(verbatim: marker + " " + String(text.characters)).padding(
            .leading, CGFloat(depth) * 18)
        case .code(let text, _):
          Text(verbatim: text).font(Type.mono(14)).padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Type.sunken, in: .rect(cornerRadius: 9))
        case .diagram: Button("Diagram: open on the web page", action: onDiagram)
        case .table(let rows):
          Grid(alignment: .leading, horizontalSpacing: 26, verticalSpacing: 8) {
            ForEach(rows.indices, id: \.self) { row in
              GridRow {
                ForEach(rows[row].indices, id: \.self) { Text(String(rows[row][$0].characters)) }
              }
            }
          }
        case .rule: Type.rule.frame(height: 1)
        }
      }
    }
    .font(Type.serif(17.5)).lineSpacing(4).fixedSize(horizontal: false, vertical: true)
  }
}

@MainActor final class Pictures {
  init(hub: any HubSending) {}
  func clear() {}
}

struct CardPicture: View {
  let pictures: Pictures
  let project: String
  let attachment: AttachmentRef
  var body: some View { Text(verbatim: attachment.name).font(Type.ui(14)) }
}
