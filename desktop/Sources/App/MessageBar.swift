import DeskCore
import SwiftUI

/// On the line above the Dock while the bar is closed: whether a Claude session
/// hears you, or that one has replied. A press opens the bar.
struct MessageButton: View {
  let desk: Desk
  @Environment(WindowParts.self) private var window

  var body: some View {
    let reach = desk.reach
    let isNew = desk.hasNewReply
    let words = isNew ? "Claude replied" : reach.trouble == nil ? "Message Claude" : reach.words
    Button {
      window.write()
    } label: {
      HStack(spacing: 8) {
        ReachMark(reach: reach, isNew: isNew)
        Text(verbatim: words)
        Text(verbatim: "/").font(Type.mono(12)).foregroundStyle(.white.opacity(0.65))
      }
      .font(Type.ui(14, 600)).foregroundStyle(.white).fixedSize()
      .padding(.horizontal, 16).frame(height: 30).background(Glass(radius: 15))
      .contentShape(.capsule)
    }
    .spot(.info(.message), in: window)
    .accessibilityLabel(Text(verbatim: isNew ? "Claude replied. Your messages" : "Message Claude"))
    .accessibilityValue(Text(verbatim: reach.words))
  }
}

/// Filled when a message would reach Claude, a ring when it would not.
private struct ReachMark: View {
  let reach: Reach
  var isNew = false

  var body: some View {
    let isOpen = reach.trouble == nil
    let colour = isNew || reach == .busy ? Type.rgb(0xF0A93B) : Type.rgb(0x4CC38A)
    Circle().fill(isOpen || isNew ? colour : .clear)
      .strokeBorder(isOpen || isNew ? .clear : .white.opacity(0.7), lineWidth: 1.5)
      .frame(width: 8, height: 8).accessibilityHidden(true)
  }
}

/// The open bar, above the line, with your messages over it when you ask for them.
struct MessageBar: View {
  let desk: Desk
  let width: CGFloat
  /// How tall your messages may get.
  let room: CGFloat
  @Environment(WindowParts.self) private var window
  /// Each asks for the cursor.
  private let calls = State(initialValue: 1)

  init(desk: Desk, width: CGFloat, room: CGFloat) {
    (self.desk, self.width, self.room) = (desk, width, room)
  }

  var body: some View {
    VStack(spacing: 8) {
      if window.showsMessages { MessageList(desk: desk).frame(height: room) }
      VStack(alignment: .leading, spacing: 8) {
        HStack(alignment: .bottom, spacing: 12) {
          arrow
          field.frame(minHeight: 34)
          if let recipient = desk.recipient { chip(recipient) }
          send
        }
        if let trouble = desk.messageError ?? desk.reach.trouble {
          Text(verbatim: trouble).font(Type.ui(13.5)).foregroundStyle(.white.opacity(0.85))
            .fixedSize(horizontal: false, vertical: true).padding(.leading, 46)
        }
      }
      .padding(12).background(Glass())
    }
    .frame(width: width).foregroundStyle(.white)
    .overlay(alignment: .bottomTrailing) {
      if window.isPicking { sessions.offset(x: -96, y: -58) }
    }
    .spot(.bar, in: window)
    // Another project, or the list of messages: the cursor stays in the field.
    .onChange(of: window.showsMessages) { calls.wrappedValue += 1 }
    .onChange(of: desk.hasNewReply) { if window.showsMessages { desk.sawReplies() } }
    .accessibilityElement(children: .contain).accessibilityLabel("Message Claude")
  }

  private var project: String? { desk.projects.first { $0.key == desk.partner }?.name }

  private var arrow: some View {
    Button {
      window.showsMessages.toggle()
    } label: {
      Image(systemName: window.showsMessages ? "chevron.down" : "chevron.up")
        .font(.system(size: 13, weight: .bold)).frame(width: 34, height: 34)
        .background(.white.opacity(0.14), in: .rect(cornerRadius: 9)).contentShape(.rect)
        .overlay(alignment: .topTrailing) {
          if desk.hasNewReply { ReachMark(reach: .live, isNew: true).offset(x: 2, y: -2) }
        }
    }
    .accessibilityLabel(window.showsMessages ? "Hide your messages" : "Show your messages")
  }

  private var field: some View {
    VStack(alignment: .leading, spacing: 8) {
      PastedPictures(files: desk.messagePictures, project: desk.partner, draft: Desk.messageField)
      TextBox(
        hint: desk.messages.isEmpty ? "Message Claude…" : "Reply, or send something new…",
        text: Bindable(desk).message, look: .dark, name: "/message", calls: calls.wrappedValue,
        onPictures: { pictures in Task { await desk.paste(pictures, on: Desk.messageField) } })
    }
  }

  private func chip(_ session: LiveSession) -> some View {
    let isOnly = desk.recipients.count < 2
    let isLatest = session.id == desk.recipients.first?.id
    let label = HStack(spacing: 7) {
      ReachMark(reach: desk.reach)
      Text(verbatim: desk.name(of: session) + (isLatest && !isOnly ? " · latest" : ""))
      if desk.isAll, let project {
        Text(verbatim: "· " + project).lineLimit(1).truncationMode(.middle).frame(maxWidth: 160)
      }
      if !isOnly { Image(systemName: "chevron.down").font(.system(size: 9, weight: .bold)) }
    }
    .font(Type.ui(13.5, 600)).fixedSize().padding(.horizontal, 12).frame(height: 34)
    .background(.white.opacity(0.14), in: .capsule)
    return Group {
      if isOnly {
        label.accessibilityElement(children: .combine)
      } else {
        Button {
          window.isPicking.toggle()
        } label: {
          label.contentShape(.capsule)
        }
        .accessibilityHint("Which Claude session gets the message")
      }
    }
    .accessibilityValue(Text(verbatim: desk.reach.words))
  }

  private var sessions: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text("Send to which Claude session?").font(Type.ui(13)).foregroundStyle(Type.ink3)
        .padding(.horizontal, 12).padding(.vertical, 6)
      ForEach(desk.recipients) { session in
        let isOn = session.id == desk.recipient?.id
        Button {
          desk.pickRecipient(session.id)
          window.isPicking = false
          calls.wrappedValue += 1
        } label: {
          VStack(alignment: .leading, spacing: 1) {
            Text(verbatim: desk.name(of: session)).font(Type.ui(15, 600))
            Text(verbatim: desk.line(about: session)).font(Type.ui(13)).foregroundStyle(Type.ink2)
          }
          .padding(.horizontal, 12).padding(.vertical, 7)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(isOn ? Type.tint : .clear, in: .rect(cornerRadius: 8)).contentShape(.rect)
        }
        .accessibilityAddTraits(isOn ? .isSelected : [])
      }
    }
    .padding(6).frame(width: 320).tipBox()
  }

  private var send: some View {
    Button {
      window.sendMessage()
    } label: {
      Text(verbatim: desk.isSendingMessage ? "Sending…" : "Send").font(Type.ui(15, 600))
        .padding(.horizontal, 16).frame(height: 34).fixedSize()
        .background(Type.blue.opacity(desk.canSendMessage ? 1 : 0.45), in: .rect(cornerRadius: 9))
        .contentShape(.rect)
    }
    .disabled(!desk.canSendMessage)
  }
}

/// What you wrote to Claude in this project, and what it answered.
private struct MessageList: View {
  let desk: Desk
  @Environment(WindowParts.self) private var window
  /// `@State` needs full Xcode.
  private let showsAll = State(initialValue: false)
  /// The latest ones, shown before "Show earlier".
  private static let recent = 6

  init(desk: Desk) { self.desk = desk }

  var body: some View {
    let all = desk.messages
    let shown = showsAll.wrappedValue ? all[...] : all.suffix(Self.recent)
    let name = desk.projects.first { $0.key == desk.partner }?.name
    VStack(alignment: .leading, spacing: 0) {
      HStack {
        Text(verbatim: "Your messages" + (name.map { " · " + $0 } ?? "")).font(Type.ui(15, 600))
          .accessibilityAddTraits(.isHeader)
        Spacer()
        Button {
          window.showsMessages = false
        } label: {
          Text("Close").font(Type.ui(14)).foregroundStyle(Type.ink3).contentShape(.rect)
        }
      }
      .padding(.horizontal, 24).padding(.vertical, 14)
      if all.isEmpty {
        Text(
          "Send Claude something new here: a task, a question, a change of plan. Its answers show up here; anything it needs from you comes as a card."
        )
        .font(Type.serif(18)).foregroundStyle(Type.ink2).padding(.horizontal, 24)
        Spacer(minLength: 0)
      } else {
        ScrollOrPicture {
          VStack(alignment: .leading, spacing: 14) {
            if shown.count < all.count {
              Button {
                showsAll.wrappedValue = true
              } label: {
                Text(verbatim: "Show earlier (\(all.count - shown.count))")
                  .font(Type.ui(14, 500)).foregroundStyle(Type.ink3).contentShape(.rect)
              }
            }
            let newCards = desk.newCards
            ForEach(shown, id: \.message.seq) { said in
              if said.message.author == .human { yours(said) } else { claudes(said.message) }
              if let cards = newCards[said.message.seq] { link(to: cards) }
            }
          }
          .padding(.horizontal, 24).padding(.bottom, 20)
          .frame(maxWidth: .infinity, alignment: .leading)
        }
      }
    }
    .foregroundStyle(Type.ink)
    .background {
      ZStack {
        RoundedRectangle(cornerRadius: 16)
          .fill(Type.paper.shadow(.drop(color: .black.opacity(0.4), radius: 24, y: 14)))
          .edged(16)
        // Cards that came without their messages are asked for whole.
        ForEach(desk.messageCards, id: \.self) { Color.clear.modifier(OnScreen(id: $0)) }
      }
    }
    .accessibilityElement(children: .contain).accessibilityLabel("Your messages")
  }

  /// To the cards Claude posted meanwhile, the first of them if there are more.
  private func link(to cards: [Item]) -> some View {
    let words =
      cards.count == 1 ? "1 new card: “\(cards[0].shownTitle)”" : "\(cards.count) new cards"
    return Button {
      window.find(cards[0].id)
    } label: {
      Text(verbatim: words).font(Type.ui(14, 600)).foregroundStyle(Type.blue).lineLimit(1)
        .padding(.horizontal, 12).padding(.vertical, 5)
        .overlay(Capsule().strokeBorder(Type.blue.opacity(0.4))).contentShape(.capsule)
    }
    .accessibilityHint("Shows the card")
  }

  private func time(_ message: Message) -> String {
    Date(timeIntervalSince1970: Double(message.at) / 1000)
      .formatted(date: .omitted, time: .shortened)
  }

  private func yours(_ said: Desk.Said) -> some View {
    VStack(alignment: .trailing, spacing: 4) {
      PastedPictures(files: said.message.attachments ?? [], project: desk.partner)
      if let text = said.message.text, !text.isEmpty {
        Text(verbatim: text).font(Type.ui(15.5)).textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, 14).padding(.vertical, 9)
          .background(Type.tint, in: .rect(cornerRadius: 12))
      }
      Text(verbatim: "You · \(time(said.message))" + (said.progress.map { " · " + $0 } ?? ""))
        .font(Type.ui(12.5)).foregroundStyle(Type.ink3)
    }
    .padding(.leading, 90).frame(maxWidth: .infinity, alignment: .trailing)
    // Each picture is a button of its own.
    .accessibilityElement(children: said.message.attachments?.isEmpty == false ? .contain : .combine)
  }

  private func claudes(_ message: Message) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(verbatim: "Claude · \(time(message))").font(Type.ui(12.5)).foregroundStyle(Type.ink3)
      if let happening = message.happening {
        Text(verbatim: happening).font(Type.ui(14, 500)).foregroundStyle(Type.ink3)
      }
      if let text = message.text, !text.isEmpty {
        MarkdownView(text) { Task { await window.board.openWebPage(from: Board.headline) } }
      }
    }
  }
}

/// Starts at the last message, the one you came for. A picture can't hold a scroll view.
private struct ScrollOrPicture<Content: View>: View {
  @ViewBuilder let content: Content
  @Environment(\.isPicture) private var isPicture

  var body: some View {
    if isPicture {
      ViewThatFits(in: .vertical) {
        content.frame(maxHeight: .infinity, alignment: .top)
        Color.clear.overlay(alignment: .bottom) {
          content.fixedSize(horizontal: false, vertical: true)
        }
        .clipped()
      }
    } else {
      ScrollView { content }.defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.bottom, for: .sizeChanges)
    }
  }
}
