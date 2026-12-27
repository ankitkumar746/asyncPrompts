import DeskCore
import SwiftUI

/// What you and Claude wrote on a card since it was posted: the latest from
/// each side, and earlier ones on request.
struct Conversation: View {
  let item: Item
  let talk: Talk
  @Environment(WindowParts.self) private var window
  @Environment(\.isInLazyStack) private var isInLazyStack
  @Environment(\.accessibilityEnabled) private var hasScreenReader
  @Environment(\.isPicture) private var isPicture
  @Environment(\.pictureRoom) private var pictureRoom

  /// A picture holds no more of them than can be seen.
  private var shown: ArraySlice<Message> {
    if isPicture, let pictureRoom { talk.shown.fillingWithMessages(pictureRoom) } else { talk.shown[...] }
  }

  var body: some View {
    if item.isCut {
      small("This conversation is very long. Some of it is only on the web page.")
    }
    if talk.folded > 0 {
      Button {
        window.board.showEarlier(item)
      } label: {
        small("Show earlier (\(talk.folded))").contentShape(.rect)
      }
    }
    ForEach(shown, id: \.seq) { message in
      if message.author == .agent,
        MarkdownView.isSpread(
          message.text ?? "", isInLazyStack: isInLazyStack, hasScreenReader: hasScreenReader)
      {
        parts(of: message)
      } else {
        VStack(alignment: .leading, spacing: 8) { parts(of: message) }
          .accessibilityElement(children: .contain)
          .accessibilityLabel(message.author == .human ? "You" : "Claude")
      }
    }
  }

  @ViewBuilder private func parts(of message: Message) -> some View {
    if let happening = message.happening { small(happening) }
    if message.author == .human { yours(message) } else { claudes(message) }
  }

  private func small(_ words: String) -> some View {
    Text(verbatim: words).font(Type.ui(14, 500)).foregroundStyle(Type.ink3)
  }

  @ViewBuilder private func yours(_ message: Message) -> some View {
    let words = [message.picked, message.text].compactMap { $0 }.filter { !$0.isEmpty }
    let files = message.attachments ?? []
    if !words.isEmpty || !files.isEmpty {
      VStack(alignment: .leading, spacing: 8) {
        PastedPictures(files: files, project: window.board.desk.project(of: item.id))
        Text(verbatim: words.isEmpty ? "You" : "You: " + words.joined(separator: "\n"))
          .font(Type.serif(18)).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
      }
      .padding(.leading, 14)
      .overlay(alignment: .leading) { Type.blue.frame(width: 2) }
    }
  }

  @ViewBuilder private func claudes(_ message: Message) -> some View {
    if let text = message.text, !text.isEmpty {
      MarkdownView(text) { Task { await window.board.openWebPage(from: item.id) } }
    }
    CardPictures(card: item.id, files: message.attachments ?? [])
  }
}
