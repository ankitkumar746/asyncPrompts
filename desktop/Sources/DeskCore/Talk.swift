/// The messages of a card after the one that posted it: the latest from each
/// side, and the earlier ones, which wait behind a button.
public struct Talk: Equatable {
  /// How many earlier messages one press shows: each takes memory.
  public static let step = 20

  /// In the order they were written.
  public let shown: [Message]
  /// How many earlier ones are still folded.
  public let folded: Int
  /// Where the conversation begins (`from`) once one more step is shown.
  public let firstOfNextStep: Int?

  /// `from`: the `seq` of the first earlier message to show. Not how many: then
  /// each new message would take the oldest away, and move what you read.
  public init(_ item: Item, from first: Int? = nil) {
    let said = item.thread.dropFirst().filter { !$0.isSilent && !item.isOpenProposal($0) }
    let latest = [said.last { $0.author == .human }, said.last { $0.author == .agent }]
      .compactMap { $0?.seq }
    let isShown = { (message: Message) in
      latest.contains(message.seq) || first.map { message.seq >= $0 } == true
    }
    shown = said.filter(isShown)
    folded = said.count - shown.count
    firstOfNextStep = said.filter { !isShown($0) }.suffix(Self.step).first?.seq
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
