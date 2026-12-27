import Foundation
import os

// What the hub and the app say to each other: one JSON message per line, as
// src/hub/desk.ts writes and checks them. Every name used on the wire is in
// this file. Tests/fixtures holds the hub's own messages to compare with.

/// The version of these messages (`DESK_VERSION` in the hub).
public let deskVersion = 1

/// The longest line either side reads, without its end (`MAX_LINE_BYTES` in the hub).
let maxLineBytes = 8 * 1024 * 1024

/// A word the hub may add to later: one this app doesn't know is read as `.other`.
public protocol OpenWord: RawRepresentable, Codable, Sendable where RawValue == String {
  static var other: Self { get }
}

extension OpenWord {
  public init(from decoder: any Decoder) throws {
    let word = try decoder.singleValueContainer().decode(String.self)
    self = Self(rawValue: word) ?? .other
  }
}

// MARK: - Projects

/// How answers reach Claude.
public enum DeliveryHealth: String, OpenWord {
  case channelLive = "channel_live"
  case channelUnconfirmed = "channel_unconfirmed"
  case poll, other
}

public enum Activity: String, OpenWord {
  case busy, idle, unknown, other
}

/// A Claude session that is open in a project's folder.
public struct LiveSession: Codable, Equatable, Sendable, Identifiable {
  public var id: String
  public var startedAt: Int
  /// The last time Claude did something in it.
  public var lastActiveAt: Int
  public var delivery: DeliveryHealth
  public var activity: Activity
}

/// One row of the project list.
public struct ProjectSummary: Codable, Equatable, Sendable {
  public struct Session: Codable, Equatable, Sendable {
    public var delivery: DeliveryHealth
    /// Claude is waiting for answers right now.
    public var listening: Bool
    public var activity: Activity
    /// No Claude session is open in this folder.
    public var ended: Bool?
  }
  public var key: String
  public var name: String
  /// The folder, written `~/…` when it is in the home folder.
  public var path: String
  public var session: Session
  /// Cards that wait for the human, for Claude, and closed ones.
  public var needs: Int
  public var working: Int
  public var resolved: Int
  /// Its saved cards can't be read.
  public var unreadable: Bool
  public var pinned: Bool
  /// The Claude sessions open in its folder, the one active last first.
  public var sessions: [LiveSession]
}

/// The opened project's session. Times here and below are milliseconds since 1970.
public struct SessionInfo: Codable, Equatable, Sendable {
  public var id: String
  public var name: String
  public var path: String?
  /// The folder in full; `path` begins with "~" in the home folder.
  public var fullPath: String?
  public var startedAt: Int
  public var delivery: DeliveryHealth
  public var listening: Bool
  public var activity: Activity
  public var ended: Bool?
}

// MARK: - Cards

public enum Author: String, Codable, Sendable {
  case agent, human
}

public enum Verdict: String, Codable, Sendable {
  case approve, reject, acknowledge
}

public struct Option: Codable, Equatable, Sendable {
  public var id: String
  public var label: String
  public var description: String?
}

/// An option the human chose, with its label at that time.
public struct ChoiceRef: Codable, Equatable, Sendable {
  public var id: String
  public var label: String
}

/// An image on a message. `DeskAction.image` asks for the picture itself.
public struct AttachmentRef: Codable, Equatable, Sendable {
  public var id: String
  public var name: String
  public var mime: String
  public var size: Int
}

/// Claude's priority for a card: 1, 2 or 3, and why.
public struct AgentPriority: Codable, Equatable, Sendable {
  public var level: Int
  public var reason: String
  /// Absent on a message.
  public var at: Int?
}

public enum WorkState: String, OpenWord {
  case working
  case onHold = "on_hold"
  case blocked, other
}

/// What Claude is doing about a card.
public struct Work: Codable, Equatable, Sendable {
  public var state: WorkState
  public var note: String?
  /// The id of the card this one waits for.
  public var blockedBy: String?
  public var at: Int
}

public struct Resolution: Codable, Equatable, Sendable {
  public enum State: String, Codable, Sendable {
    case open, proposed, resolved
  }
  public var state: State
  /// Who proposed to close the card.
  public var by: Author?
  public var summary: String?
  public var at: Int?
}

public struct Message: Codable, Equatable, Sendable {
  public enum Event: String, OpenWord {
    case post, reply, reopen, summary, other
    case propose = "resolve_propose"
    case accept = "resolve_accept"
    case decline = "resolve_decline"
    case summarizeRequest = "summarize_request"
  }
  /// How far a message of the human has got on its way to Claude.
  public enum Delivery: String, OpenWord {
    case pending, pushed, delivered, other
  }
  public var id: String
  public var seq: Int
  public var author: Author
  public var event: Event
  public var at: Int
  public var text: String?
  public var choices: [ChoiceRef]?
  /// The text of an "Other" answer.
  public var other: String?
  public var verdict: Verdict?
  /// The card's fields Claude changed with this message.
  public var changes: [String]?
  public var delivery: Delivery?
  public var clientId: String?
  public var attachments: [AttachmentRef]?
  public var work: WorkState?
  public var priority: AgentPriority?
}

/// A card. It may arrive brief: without its texts, conversation and the fields
/// marked so below. Resolved cards always do, and open ones when a project's
/// cards are very large, in an event or a reply. `DeskAction.card` asks for the
/// whole of it.
public struct Item: Codable, Equatable, Sendable {
  public enum Kind: String, OpenWord {
    case question, suggestion, result, prompt, other
    case singleChoice = "single_choice"
    case multiChoice = "multi_choice"
  }
  public enum Status: String, Codable, Sendable {
    case needsHuman = "awaiting_human"
    case needsAgent = "awaiting_agent"
    case resolved
  }
  public var id: String
  public var kind: Kind
  public var title: String
  /// The human's own name for the card, shown instead of `title`.
  public var humanTitle: String?
  public var status: Status
  /// The human put it aside; it waits for nobody until they bring it back.
  public var later: Bool?
  public var agentPriority: AgentPriority?
  /// The human's own priority; wins over Claude's.
  public var humanPriority: Int?
  public var resolution: Resolution
  public var updatedAt: Int
  /// Grows with every change, so a lower one is out of date; but only since the
  /// project's last `cards` event, which starts afresh.
  public var version: Int
  /// The id of the session that asked, or took the card over. Not on a brief card.
  public var owner: String?
  /// The session that asked is gone, so answers wait until you hand the card to
  /// another one, or one takes it.
  public var ownerGone = false
  /// Says nothing about `status`.
  public var isBrief = false
  /// The conversation was too long to send: only its first and last messages are here.
  public var isCut = false

  public var background: String?
  public var recommendation: String?
  public var impact: String?
  public var body: String?
  public var otherFacts: [String]?
  public var options: [Option]?
  /// Goes back with an answer, so it can't pick from options that changed. Not on a brief card.
  public var optionsVersion: Int?
  public var allowOther: Bool?
  public var group: String?
  /// Empty on a brief card.
  public var thread: [Message] = []
  public var work: Work?
  public var pinned: Bool?
  /// Not on a brief card.
  public var createdAt: Int?
  /// When Claude last changed the card, once it has. Not on a brief card.
  public var agentAt: Int?

  enum CodingKeys: String, CodingKey {
    case id, kind, title, humanTitle, status, agentPriority, humanPriority, resolution
    case updatedAt, version, background, recommendation, impact, body, otherFacts, options
    case optionsVersion, allowOther, group, thread, work, pinned, ownerGone, createdAt, agentAt
    case later, owner
    case isBrief = "brief"
    case isCut = "cut"
  }
}

extension Item {
  public init(from decoder: any Decoder) throws {
    let from = try decoder.container(keyedBy: CodingKeys.self)
    id = try from.decode(String.self, forKey: .id)
    kind = try from.decode(Kind.self, forKey: .kind)
    title = try from.decode(String.self, forKey: .title)
    humanTitle = try from.decodeIfPresent(String.self, forKey: .humanTitle)
    status = try from.decode(Status.self, forKey: .status)
    agentPriority = try from.decodeIfPresent(AgentPriority.self, forKey: .agentPriority)
    humanPriority = try from.decodeIfPresent(Int.self, forKey: .humanPriority)
    later = try from.decodeIfPresent(Bool.self, forKey: .later)
    resolution = try from.decode(Resolution.self, forKey: .resolution)
    updatedAt = try from.decode(Int.self, forKey: .updatedAt)
    version = try from.decode(Int.self, forKey: .version)
    isBrief = try from.decodeIfPresent(Bool.self, forKey: .isBrief) ?? false
    if isBrief {
      ownerGone = try from.decodeIfPresent(Bool.self, forKey: .ownerGone) ?? false
      return
    }

    isCut = try from.decodeIfPresent(Bool.self, forKey: .isCut) ?? false
    background = try from.decodeIfPresent(String.self, forKey: .background)
    recommendation = try from.decodeIfPresent(String.self, forKey: .recommendation)
    impact = try from.decodeIfPresent(String.self, forKey: .impact)
    body = try from.decodeIfPresent(String.self, forKey: .body)
    otherFacts = try from.decodeIfPresent([String].self, forKey: .otherFacts)
    options = try from.decodeIfPresent([Option].self, forKey: .options)
    optionsVersion = try from.decode(Int.self, forKey: .optionsVersion)
    allowOther = try from.decodeIfPresent(Bool.self, forKey: .allowOther)
    group = try from.decodeIfPresent(String.self, forKey: .group)
    thread = try from.decode([Message].self, forKey: .thread)
    work = try from.decodeIfPresent(Work.self, forKey: .work)
    pinned = try from.decodeIfPresent(Bool.self, forKey: .pinned)
    owner = try from.decodeIfPresent(String.self, forKey: .owner)
    ownerGone = try from.decode(Bool.self, forKey: .ownerGone)
    createdAt = try from.decode(Int.self, forKey: .createdAt)
    agentAt = try from.decodeIfPresent(Int.self, forKey: .agentAt)
  }
}

// MARK: - What the app asks

/// An answer. The same `clientId` sent twice is stored once.
public struct ReplyInput: Codable, Equatable, Sendable {
  public var clientId: String
  public var text: String?
  /// Ids of the chosen options.
  public var choices: [String]?
  public var other: String?
  public var verdict: Verdict?
  /// `optionsVersion` of the card the human saw.
  public var optionsVersion: Int?
  /// Id of the first message the human saw: another one means the card was replaced.
  public var revision: String?
  /// With a pick or a verdict: the last message (`seq`) the human saw. It is refused
  /// if Claude has changed what the card says since.
  public var readUpTo: Int?
  /// Ids of the pictures that go with it (`DeskAction.addImage`), 6 at most.
  public var attachments: [String]?
}

/// Something to do in one project, and what `HubSending.send` returns for it.
public enum DeskAction: Equatable, Sendable {
  public enum Closing: String, Codable, Sendable {
    case accept, decline
  }
  /// Answer a card: `CardResult`.
  case reply(item: String, ReplyInput)
  /// Agree to Claude's proposal to close a card, or not: `CardResult`.
  case resolve(item: String, Closing, clientId: String)
  /// Put a card aside for later, or bring it back: `CardResult`. A hub from before
  /// there was a Later refuses it as `invalid`.
  case later(item: String, Bool)
  /// Give a card whose session is gone, with your answers on it, to the session open
  /// in its folder that was active last: `CardResult`. An older hub: as for `later`.
  case handOver(item: String)
  /// Push the answers held while Claude is busy, now: `{}`. An older hub: as for `later`.
  case deliverNow
  /// A message that belongs to no card, to this session or else the one active last:
  /// `CardResult`, with the "prompt" card that keeps it. Words, pictures or both.
  case prompt(String, pictures: [String]?, session: String?, clientId: String)
  /// Keep a picture for an answer or a message that is still being written:
  /// `AddedImage`. An older hub: as for `later`.
  case addImage(name: String, base64: String)
  /// Let go of one that will not be sent: `{}`.
  case removeImage(attachment: String)
  /// The whole of a brief card: `Item`. While 100 cards and images are waiting,
  /// the hub refuses more with `rate_limited`.
  case card(item: String)
  /// A picture: `ImageResult`. Waits its turn as a card does.
  case image(attachment: String)
  /// A link that opens the project's web page once: `LinkResult`.
  case link
}

extension DeskAction: Encodable {
  private enum Key: String, CodingKey {
    case `do`, item, input, action, clientId, attachment, attachments, text, session, later, name
    case base64
  }
  public func encode(to encoder: any Encoder) throws {
    var to = encoder.container(keyedBy: Key.self)
    switch self {
    case .reply(let item, let input):
      try to.encode("reply", forKey: .do)
      try to.encode(item, forKey: .item)
      try to.encode(input, forKey: .input)
    case .resolve(let item, let closing, let clientId):
      try to.encode("resolve", forKey: .do)
      try to.encode(item, forKey: .item)
      try to.encode(closing, forKey: .action)
      try to.encode(clientId, forKey: .clientId)
    case .later(let item, let later):
      try to.encode("later", forKey: .do)
      try to.encode(item, forKey: .item)
      try to.encode(later, forKey: .later)
    case .handOver(let item):
      try to.encode("handOver", forKey: .do)
      try to.encode(item, forKey: .item)
    case .deliverNow:
      try to.encode("deliverNow", forKey: .do)
    case .prompt(let text, let pictures, let session, let clientId):
      try to.encode("prompt", forKey: .do)
      if !text.isEmpty { try to.encode(text, forKey: .text) }
      try to.encodeIfPresent(pictures, forKey: .attachments)
      try to.encodeIfPresent(session, forKey: .session)
      try to.encode(clientId, forKey: .clientId)
    case .addImage(let name, let base64):
      try to.encode("addImage", forKey: .do)
      try to.encode(name, forKey: .name)
      try to.encode(base64, forKey: .base64)
    case .removeImage(let attachment):
      try to.encode("removeImage", forKey: .do)
      try to.encode(attachment, forKey: .attachment)
    case .card(let item):
      try to.encode("card", forKey: .do)
      try to.encode(item, forKey: .item)
    case .image(let attachment):
      try to.encode("image", forKey: .do)
      try to.encode(attachment, forKey: .attachment)
    case .link:
      try to.encode("link", forKey: .do)
    }
  }
}

public struct CardResult: Decodable, Equatable, Sendable {
  public var item: Item
  /// For an answer: the hub already had it.
  public var duplicate: Bool?
}

struct AddedImage: Decodable, Equatable, Sendable {
  var attachment: AttachmentRef
}

public struct ImageResult: Decodable, Equatable, Sendable {
  public var mime: String
  public var data: Data

  enum CodingKeys: String, CodingKey {
    case mime
    case data = "base64"
  }
}

public struct LinkResult: Decodable, Equatable, Sendable {
  public var url: String
}

/// A whole message to the hub.
enum DeskRequest: Encodable {
  case desk(id: Int, version: Int)
  /// `Desk.all`: follow every project. Without one: follow none.
  case open(id: Int, project: String?)
  case act(id: Int, project: String, DeskAction)

  private enum Key: String, CodingKey {
    case t, id, desk, project, all, action
  }
  func encode(to encoder: any Encoder) throws {
    var to = encoder.container(keyedBy: Key.self)
    switch self {
    case .desk(let id, let version):
      try to.encode("desk", forKey: .t)
      try to.encode(id, forKey: .id)
      try to.encode(version, forKey: .desk)
    case .open(let id, let project):
      try to.encode("open", forKey: .t)
      try to.encode(id, forKey: .id)
      if project == Desk.all {
        try to.encode(true, forKey: .all)
      } else {
        try to.encodeIfPresent(project, forKey: .project)
      }
    case .act(let id, let project, let action):
      try to.encode("do", forKey: .t)
      try to.encode(id, forKey: .id)
      try to.encode(project, forKey: .project)
      try to.encode(action, forKey: .action)
    }
  }
}

// MARK: - What the hub sends

/// Why a request failed: the hub's own code (`conflict`, `not_found`,
/// `rate_limited`, …), or one of the app's below.
public struct HubError: Error, Codable, Equatable, Sendable {
  public var code: String
  public var message: String
  /// With `version`: the desk version the hub speaks.
  public var desk: Int?

  /// No connection, or it ended before the reply: the request may have been done or not.
  static let gone = HubError(code: "gone", message: "asyncPrompts is not running.")
  static let pathTooLong = HubError(
    code: "path_too_long", message: "The path of the hub's socket file is too long for macOS.")
  static let unreadable = HubError(
    code: "unreadable", message: "The hub's answer could not be read.")
  static let tooLong = HubError(code: "too_long", message: "This is too long to send.")
}

public enum HubEvent: Equatable, Sendable {
  case projects([ProjectSummary])
  case session(project: String, SessionInfo)
  /// Every card of the project, in order; each follows as `card`, then `ready`.
  /// What was known of its cards no longer counts, versions included.
  case cards(project: String, ids: [String])
  case card(project: String, Item)
  /// This app can't read this card; nil when not even which one it is.
  case cardUnreadable(project: String, id: String?)
  case ready(project: String)
  /// There is no such project (any more).
  case missing(project: String)
}

/// A message from the hub.
enum HubMessage: Equatable, Sendable {
  case event(HubEvent)
  /// The result as JSON, for who asked to read.
  case reply(id: Int, Result<Data, HubError>)

  /// nil for a message this app doesn't know. Throws when it can't be read.
  init?(line: Data) throws {
    switch try JSONDecoder().decode(Line.self, from: line) {
    case .event(let event): self = .event(event)
    case .refusal(let id, let error): self = .reply(id: id, .failure(error))
    case .result(let id):
      let result = try? Self.result(in: line)
      self = .reply(id: id, result.map { .success($0) } ?? .failure(.unreadable))
    case .unknown: return nil
    }
  }

  private static func result(in line: Data) throws -> Data {
    let whole = try JSONSerialization.jsonObject(with: line) as? [String: Any]
    return try JSONSerialization.data(
      withJSONObject: whole?["result"] ?? NSNull(),
      options: [.fragmentsAllowed, .withoutEscapingSlashes])
  }

  private static let log = Logger(
    subsystem: "io.github.ankitkumar746.asyncprompts", category: "hub")

  private enum Line: Decodable {
    case event(HubEvent)
    case result(id: Int)
    case refusal(id: Int, HubError)
    case unknown

    enum Key: String, CodingKey {
      case t, event, project, data, id, ok, error
    }
    init(from decoder: any Decoder) throws {
      let from = try decoder.container(keyedBy: Key.self)
      switch try from.decode(String.self, forKey: .t) {
      case "event":
        self = try Self.event(from).map { .event($0) } ?? .unknown
      case "reply":
        let id = try from.decode(Int.self, forKey: .id)
        // From here on nothing may throw: the request would wait for good.
        if (try? from.decode(Bool.self, forKey: .ok)) == true {
          self = .result(id: id)
        } else {
          let error = try? from.decode(HubError.self, forKey: .error)
          self = .refusal(id: id, error ?? .unreadable)
        }
      default:
        self = .unknown
      }
    }

    private static func event(_ from: KeyedDecodingContainer<Key>) throws -> HubEvent? {
      func data<T: Decodable>() throws -> T { try from.decode(T.self, forKey: .data) }
      func project() throws -> String { try from.decode(String.self, forKey: .project) }
      switch try from.decode(String.self, forKey: .event) {
      case "projects": return .projects(try data())
      case "session": return .session(project: try project(), try data())
      case "cards": return .cards(project: try project(), ids: try data())
      case "card":
        let project = try project()
        do { return .card(project: project, try data()) } catch {
          log.error("a card can't be read: \(error, privacy: .private)")
          struct Named: Decodable { var id: String }
          let card: Named? = try? data()
          return .cardUnreadable(project: project, id: card?.id)
        }
      case "ready": return .ready(project: try project())
      case "missing": return .missing(project: try project())
      default: return nil
      }
    }
  }
}
