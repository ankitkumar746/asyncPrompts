/// The messages of a card after the one that posted it: the latest from each
/// side, and the earlier ones, which wait behind a button.
public struct Talk: Equatable {
  /// How many earlier messages one press shows: each takes memory.
  public static let step = 20

  /// In the order they were written.
  public let shown: [Message]
  /// How many earlier ones are still folded.
  public let folded: Int
  /// The `seq`s of the earlier ones that one more press shows.
  public let nextStep: [Int]

  /// What stays shown, whoever writes next: it is being read.
  public struct Kept: Equatable {
    public var seqs: Set<Int>
    /// And every message after this one.
    public var after: Int
  }

  public init(_ item: Item, keeping kept: Kept? = nil) {
    let said = item.thread.dropFirst().filter { !$0.isSilent && !item.isOpenProposal($0) }
    let latest = [said.last { $0.author == .human }, said.last { $0.author == .agent }]
      .compactMap { $0?.seq }
    let isShown = { (message: Message) in
      latest.contains(message.seq)
        || kept.map { message.seq > $0.after || $0.seqs.contains(message.seq) } == true
    }
    shown = said.filter(isShown)
    folded = said.count - shown.count
    nextStep = said.filter { !isShown($0) }.suffix(Self.step).map(\.seq)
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
