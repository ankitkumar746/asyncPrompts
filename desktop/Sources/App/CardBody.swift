import DeskCore
import SwiftUI

/// A whole card: what it says, the conversation, and where it is answered.
struct CardBody: View {
  enum Style: Equatable {
    /// In the list. Only long texts scroll; everything else is always there.
    case listed
    /// In front of the stack: it gets no taller than the room it is in, or than
    /// `room` in a picture, so the options scroll with the text if they must.
    case front(room: CGFloat?)
    /// Nearly as large as the window (`BigCard`), with the answer beside the text.
    case beside
    /// The same with the answer below, in no more than this room.
    case under(room: CGFloat)
  }

  let desk: Desk
  let item: Item
  let style: Style

  @Environment(WindowParts.self) private var window
  @Environment(\.isPicture) private var isPicture

  private var room: CGFloat? {
    if case .front(let room?) = style { room - Self.above - Self.below } else { nil }
  }
  private static let above: CGFloat = 23
  private static let below: CGFloat = 26

  var body: some View {
    FitColumn(room: room) {
      VStack(alignment: .leading, spacing: 0) {
        top
        Text(verbatim: item.shownTitle).font(Type.serif(30, 500)).textSelection(.enabled)
          .modifier(HeadingArea(id: item.id, inList: style == .listed, isWords: true))
          .padding(.top, 13)
          .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
        if let trouble = window.board.webTrouble[item.id] {
          Trouble(words: trouble).padding(.top, 8)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading).padding(.bottom, 8)
      .modifier(HeadingArea(id: item.id, inList: style == .listed))
      Group {
        if item.isBrief {
          Loading(desk: desk, item: item)
        } else if isPicture || window.built != .top {
          AnswerArea(desk: desk, item: item, style: style)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading).givesWay()
    }
    .foregroundStyle(Type.ink).padding(.horizontal, 32)
    .padding(.top, Self.above).padding(.bottom, Self.below)
    .modifier(EmptyPaper(id: item.id))
    .environment(\.openURL, window.openLink(from: item.id))
    .accessibilityElement(children: .contain).accessibilityLabel(Text(verbatim: item.shownTitle))
    .modifier(OnScreen(id: item.id))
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
      CardTime(item: item)
      SizeButton(item: item)
      if style == .listed {
        Button {
          window.board.fold(item.id)
        } label: {
          Image(systemName: "chevron.up").modifier(TopIcon())
        }
        .accessibilityLabel("Fold the card")
      }
    }
  }
}

/// In place of the text while only the card's heading is here, and below the text of a
/// closed card that is not the latest.
struct Loading: View {
  let desk: Desk
  let item: Item
  @Environment(WindowParts.self) private var window

  var body: some View {
    if let trouble = desk.errors[item.id] {
      HStack(spacing: 12) {
        Trouble(words: trouble)
        Button("Try again") { desk.current.map { window.sight.retry(item.id, in: $0) } }
          .font(Type.ui(14, 500)).foregroundStyle(Type.blue)
      }
    } else {
      Text("Loading the rest of this card…").font(Type.ui(14)).foregroundStyle(Type.ink3)
    }
  }
}

/// When the card was made, or once Claude has changed it, when that was. The pointer
/// on it then shows when it was made.
struct CardTime: View {
  let item: Item
  var isBig = false
  @Environment(WindowParts.self) private var window

  var body: some View {
    if let words = item.timeWords() {
      let time = Text(verbatim: words).font(Type.ui(13)).foregroundStyle(Type.ink3)
        .monospacedDigit().lineLimit(1).fixedSize().padding(.leading, 6)
      if item.agentAt != nil, let created = item.createdWords() {
        let spot = WindowParts.Spot.info(.created(card: item.id, words: created, isBig: isBig))
        time.spot(spot, in: window).onDisappear { window.places[spot] = nil }
          .accessibilityLabel("\(words). \(created)")
      } else {
        time
      }
    }
  }
}

/// Makes the card big, or small again.
struct SizeButton: View {
  let item: Item
  @Environment(WindowParts.self) private var window

  var body: some View {
    let isBig = window.board.big?.id == item.id
    Button {
      if isBig { window.makeSmall() } else { window.grow(item.id) }
    } label: {
      Image(
        systemName: isBig
          ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right"
      )
      .modifier(TopIcon(isOn: isBig))
    }
    .help(isBig ? "Make the card small again (esc)" : "Make the card bigger")
    .accessibilityLabel(isBig ? "Make the card small again" : "Make the card bigger")
  }
}

/// The upper part of a card: a double-click makes it big, or small again, and in the
/// list a click folds it. Dragging over the heading still selects its words.
struct HeadingArea: ViewModifier {
  let id: String
  var inList = false
  /// Words that can be selected take a click themselves; the buttons beside them
  /// must not count as the heading too.
  var isWords = false
  @Environment(WindowParts.self) private var window

  func body(content: Content) -> some View {
    let click = TapGesture().onEnded { window.clickHeading(of: id, inList: inList) }
    if isWords {
      content.simultaneousGesture(click)
    } else {
      content.contentShape(.rect).gesture(click)
    }
  }
}

/// A double-click on the card's paper, up to its edges, does the same. It lies behind
/// everything on the card, so it gets only the clicks that nothing else takes.
struct EmptyPaper: ViewModifier {
  let id: String
  @Environment(WindowParts.self) private var window

  func body(content: Content) -> some View {
    content.background {
      Color.clear.contentShape(.rect)
        .onTapGesture { window.clickHeading(of: id, inList: false) }
        .accessibilityHidden(true)
    }
  }
}

/// Says which cards can be seen, also of a card behind that shows its line.
struct OnScreen: ViewModifier {
  let id: String
  @Environment(WindowParts.self) private var window
  @Environment(\.isPicture) private var isPicture
  /// The project this view was made for: by the time it leaves, another one
  /// may be shown. Written out, because the `@State` shorthand needs full Xcode.
  private let project = State<String?>(initialValue: nil)

  func body(content: Content) -> some View {
    content
      .onAppear {
        // A card in a picture is not on screen.
        guard !isPicture, let current = window.board.desk.current else { return }
        project.wrappedValue = current
        window.sight.appeared(id, in: current)
      }
      .onDisappear { project.wrappedValue.map { window.sight.disappeared(id, in: $0) } }
  }
}

/// What the card says, and the conversation about it.
struct CardText: View {
  let item: Item
  @Environment(WindowParts.self) private var window
  @Environment(\.isPicture) private var isPicture

  /// How tall it may get in the list before it scrolls.
  static let most: CGFloat = 420

  /// Each message takes memory, so of many only those in sight are built. A
  /// stack that does so doesn't know its height; but so many fill any card.
  static func isLong(_ item: Item, in window: WindowParts) -> Bool {
    window.board.isLongTalk(item.id) && window.board.talk(on: item).shown.count > Talk.step
  }

  var body: some View {
    let talk = window.board.talk(on: item)
    Group {
      if Self.isLong(item, in: window), !isPicture {
        LazyVStack(alignment: .leading, spacing: 12) { texts(talk) }
          .environment(\.isInLazyStack, true).padding(.vertical, 2)
      } else {
        VStack(alignment: .leading, spacing: 12) { texts(talk) }
          .environment(\.isInLazyStack, Self.isLong(item, in: window))  // the same gaps
          .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 2)
      }
    }
    .onDisappear { if !isPicture { window.board.isGone(item.id) } }
  }

  @ViewBuilder private func texts(_ talk: Talk) -> some View {
    CardFacts(item: item)
    Conversation(item: item, talk: talk)
  }
}

struct TopIcon: ViewModifier {
  var isOn = false
  func body(content: Content) -> some View {
    content.font(.system(size: 12, weight: .semibold)).foregroundStyle(isOn ? Type.blue : Type.ink3)
      .frame(width: 24, height: 22)
      .background(isOn ? Type.tint : .clear, in: .rect(cornerRadius: 6)).contentShape(.rect)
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
    CardPictures(card: item.id, files: pictures)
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
  let card: String
  let files: [AttachmentRef]
  @Environment(WindowParts.self) private var window
  var body: some View {
    if let project = window.board.desk.project(of: card) {
      ForEach(files, id: \.id) { file in
        CardPicture(pictures: window.pictures, project: project, attachment: file)
      }
    }
  }
}

/// Something that did not work, in plain words. VoiceOver says it when it appears.
struct Trouble: View {
  let words: String
  @Environment(\.isPicture) private var isPicture
  var body: some View {
    Label {
      Text(verbatim: words).fixedSize(horizontal: false, vertical: true)
    } icon: {
      Image(systemName: "exclamationmark.circle")
    }
    .font(Type.ui(14, 500)).foregroundStyle(Type.red)
    .onAppear { if !isPicture { say(words) } }
    .onChange(of: words) { say(words) }
  }
  private func say(_ words: String) { AccessibilityNotification.Announcement(words).post() }
}
