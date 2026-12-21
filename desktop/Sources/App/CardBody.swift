import DeskCore
import SwiftUI

/// A whole card: what it says, the conversation, and where it is answered.
struct CardBody: View {
  let desk: Desk
  let item: Item
  /// How tall the middle may get before it scrolls.
  let most: CGFloat

  @Environment(WindowParts.self) private var window
  @Environment(\.isPicture) private var isPicture
  /// The project this view was made for: by the time it leaves, another one
  /// may be shown. Written out, because the `@State` shorthand needs full Xcode.
  private let project: State<String>

  init(desk: Desk, item: Item, most: CGFloat) {
    self.desk = desk
    self.item = item
    self.most = most
    project = State(initialValue: desk.current ?? "")
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      top
      Text(verbatim: item.shownTitle).font(Type.serif(30, 500)).padding(.top, 13)
        .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
      if let trouble = window.board.webTrouble[item.id] { Trouble(words: trouble).padding(.top, 8) }
      if item.isBrief {
        loading.padding(.top, 8)
      } else {
        CardText(item: item, most: most)
          .padding(.top, 8)
        if item.status != .resolved { AnswerArea(desk: desk, item: item).padding(.top, 12) }
      }
    }
    .foregroundStyle(Type.ink).padding(.horizontal, 32).padding(.top, 23).padding(.bottom, 26)
    .environment(\.openURL, window.openLink(from: item.id))
    .accessibilityElement(children: .contain).accessibilityLabel(Text(verbatim: item.shownTitle))
    // A card in a picture is not on screen.
    .onAppear { if !isPicture { window.sight.appeared(item.id, in: project.wrappedValue) } }
    .onDisappear { if !isPicture { window.sight.disappeared(item.id, in: project.wrappedValue) } }
  }

  private var top: some View {
    HStack(spacing: 8) {
      Tags(item: item)
      Spacer()
      if window.board.marked == item.id {
        Text(verbatim: "⌘ ↵").font(Type.mono(12)).foregroundStyle(Type.ink3)
          .padding(.horizontal, 6).padding(.vertical, 2)
          .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(Type.rule))
          .help("⌘ ↵ sends this card").accessibilityLabel("Command Return sends this card")
      }
      Text(verbatim: item.standing).font(Type.ui(13)).foregroundStyle(Type.ink3)
      Button {
        Task { await window.board.openWebPage(from: item.id) }
      } label: {
        Image(systemName: "arrow.up.right.square").modifier(TopIcon())
      }
      .help("Open on the web page").accessibilityLabel("Open on the web page")
      if item.status != .needsHuman {
        Button {
          window.board.fold(item.id)
        } label: {
          Image(systemName: "chevron.up").modifier(TopIcon())
        }
        .accessibilityLabel("Fold the card")
      }
    }
  }

  @ViewBuilder private var loading: some View {
    if let trouble = desk.errors[item.id] {
      HStack(spacing: 12) {
        Trouble(words: trouble)
        Button("Try again") { window.sight.retry(item.id, in: project.wrappedValue) }
          .font(Type.ui(14, 500)).foregroundStyle(Type.blue)
      }
    } else {
      Text("Loading the rest of this card…").font(Type.ui(14)).foregroundStyle(Type.ink3)
    }
  }
}

/// What the card says, and the conversation about it.
private struct CardText: View {
  let item: Item
  let most: CGFloat
  @Environment(WindowParts.self) private var window
  @Environment(\.isPicture) private var isPicture

  var body: some View {
    let talk = window.board.talk(on: item)
    // Each message takes memory, so of many only those in sight are built. A
    // stack that does so doesn't know its height; but so many fill any card.
    let isLong = window.board.isLongTalk(item.id) && talk.shown.count > Talk.step && !isPicture
    Scroller(most: most, isFull: isLong, onScroll: { window.board.reads(item.id, $0) }) {
      if isLong {
        LazyVStack(alignment: .leading, spacing: 12) { texts(talk) }
          .environment(\.isInLazyStack, true).padding(.vertical, 2)
      } else {
        VStack(alignment: .leading, spacing: 12) { texts(talk) }
          .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 2)
      }
    }
    .onDisappear { if !isPicture { window.board.reads(item.id, false) } }
  }

  @ViewBuilder private func texts(_ talk: Talk) -> some View {
    CardFacts(item: item)
    Conversation(item: item, talk: talk)
  }
}

private struct TopIcon: ViewModifier {
  func body(content: Content) -> some View {
    content.font(.system(size: 12, weight: .semibold)).foregroundStyle(Type.ink3)
      .frame(width: 24, height: 22).contentShape(.rect)
  }
}

/// What Claude wrote when it posted the card.
private struct CardFacts: View {
  let item: Item
  @Environment(WindowParts.self) private var window

  private var pictures: [AttachmentRef] { item.thread.first?.attachments ?? [] }
  private var hasDetails: Bool {
    item.body != nil || !pictures.isEmpty || item.otherFacts?.isEmpty == false
  }

  var body: some View {
    if let background = item.background {
      markdown(background).foregroundStyle(Type.ink2)
    }
    labelled("Claude suggests", item.recommendation)
    labelled(item.impactLabel, item.impact)
    if let note = item.work?.note, item.status == .needsAgent { labelled("Now", note) }
    let isOpen = window.board.hasDetailsOpen(item.id)
    if hasDetails {
      Button {
        window.board.foldDetails(item.id)
      } label: {
        HStack(spacing: 6) {
          Image(systemName: "chevron.right").font(.system(size: 10, weight: .bold))
            .rotationEffect(.degrees(isOpen ? 90 : 0))
          Text(isOpen ? "Hide details" : "Show details")
        }
        .font(Type.ui(14, 500)).foregroundStyle(Type.ink3).contentShape(.rect)
      }
    }
    if isOpen { details }
  }

  @ViewBuilder private var details: some View {
    if let body = item.body { markdown(body) }
    CardPictures(files: pictures)
    if let facts = item.otherFacts, !facts.isEmpty {
      Text("Other things Claude noticed").font(Type.ui(13.5, 500)).foregroundStyle(Type.ink3)
      ForEach(facts.indices, id: \.self) { index in
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(verbatim: "•").foregroundStyle(Type.ink3).accessibilityHidden(true)
          markdown(facts[index])
        }
      }
    }
  }

  @ViewBuilder private func labelled(_ label: String, _ words: String?) -> some View {
    if let words {
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: label).font(Type.ui(13.5, 500)).foregroundStyle(Type.ink3)
        markdown(words)
      }
    }
  }

  private func markdown(_ source: String) -> some View {
    MarkdownView(source, onOpenPage: openWebPage)
  }

  private func openWebPage() { Task { await window.board.openWebPage(from: item.id) } }
}

/// The pictures Claude attached.
struct CardPictures: View {
  let files: [AttachmentRef]
  @Environment(WindowParts.self) private var window
  var body: some View {
    if let project = window.board.desk.current {
      ForEach(files, id: \.id) { file in
        CardPicture(pictures: window.pictures, project: project, attachment: file)
      }
    }
  }
}

/// Something that did not work, in plain words. VoiceOver says it when it appears.
struct Trouble: View {
  let words: String
  var body: some View {
    Label {
      Text(verbatim: words).fixedSize(horizontal: false, vertical: true)
    } icon: {
      Image(systemName: "exclamationmark.circle")
    }
    .font(Type.ui(14, 500)).foregroundStyle(Type.rgb(0xA8281F))
    .onAppear { say(words) }
    .onChange(of: words) { say(words) }
  }
  private func say(_ words: String) { AccessibilityNotification.Announcement(words).post() }
}
