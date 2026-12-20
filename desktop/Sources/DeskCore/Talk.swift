/// The messages of a card after the one that posted it: the latest from each
/// side, and the earlier ones, which wait behind a button.
public struct Talk: Equatable {
  /// How many earlier messages one press shows: each takes memory.
  public static let step = 20

  /// In the order they were written.
  public let shown: [Message]
  /// How many earlier ones are still folded.
  public let folded: Int

  /// `earlier`: how many of the earlier ones to show, the newest first.
  public init(_ item: Item, earlier: Int = 0) {
    let said = item.thread.dropFirst().filter { !$0.isSilent && !item.isOpenProposal($0) }
    let latest = [said.last { $0.author == .human }, said.last { $0.author == .agent }]
      .compactMap { $0?.seq }
    let before = said.filter { !latest.contains($0.seq) }
    let opened = Set(before.suffix(earlier).map(\.seq) + latest)
    shown = said.filter { opened.contains($0.seq) }
    folded = said.count - shown.count
  }
}

extension Item {
  /// Claude's proposal to close the card, which is shown with its buttons.
  fileprivate func isOpenProposal(_ message: Message) -> Bool {
    proposesToClose && message.author == .agent && message.event == .propose
      && message.seq == thread.last { $0.event == .propose }?.seq
  }
}

extension Message {
  /// Only changed the card's state or priority: there is nothing to read.
  fileprivate var isSilent: Bool {
    text?.isEmpty != false && picked == nil && happening == nil && attachments?.isEmpty != false
  }
}
