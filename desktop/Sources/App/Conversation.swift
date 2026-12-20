import DeskCore
import SwiftUI

/// What you and Claude wrote on a card since it was posted: the latest from
/// each side, and earlier ones on request.
struct Conversation: View {
  let item: Item
  @Environment(WindowParts.self) private var window

  var body: some View {
    let talk = Talk(item, earlier: window.board.earlier(item.id))
    if item.isCut {
      small("This conversation is very long. Some of it is only on the web page.")
    }
    if talk.folded > 0 {
      Button {
        window.board.showEarlier(item.id)
      } label: {
        small("Show earlier (\(talk.folded))").contentShape(.rect)
      }
    }
    ForEach(talk.shown, id: \.seq) { message in
      VStack(alignment: .leading, spacing: 8) {
        if let happening = message.happening { small(happening) }
        if message.author == .human { yours(message) } else { claudes(message) }
      }
      .accessibilityElement(children: .contain)
      .accessibilityLabel(message.author == .human ? "You" : "Claude")
    }
  }

  private func small(_ words: String) -> some View {
    Text(verbatim: words).font(Type.ui(14, 500)).foregroundStyle(Type.ink3)
  }

  @ViewBuilder private func yours(_ message: Message) -> some View {
    let words = [message.picked, message.text].compactMap { $0 }.filter { !$0.isEmpty }
    if !words.isEmpty {
      Text(verbatim: "You: " + words.joined(separator: "\n")).font(Type.serif(18))
        .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        .padding(.leading, 14)
        .overlay(alignment: .leading) { Type.blue.frame(width: 2) }
    }
  }

  @ViewBuilder private func claudes(_ message: Message) -> some View {
    if let text = message.text, !text.isEmpty {
      MarkdownView(text) { Task { await window.board.openWebPage(from: item.id) } }
    }
    CardPictures(files: message.attachments ?? [])
  }
}
