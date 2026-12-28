import Foundation
import Testing

@testable import DeskCore

private func json(_ data: Data) throws -> Any {
  try JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed)
}

/// What the app leaves out on purpose. Anything else the hub sends must survive
/// reading and writing, so a field renamed in the hub can't go unnoticed.
private let leftOut: Set<String> = ["owner", "summaryView", "usage"]

/// The fields of `sent` that `kept` lost or changed.
private func lost(_ sent: Any, _ kept: Any?, at path: String = "") -> [String] {
  if let sent = sent as? [String: Any] {
    let kept = kept as? [String: Any]
    return sent.filter { !leftOut.contains($0.key) }
      .flatMap { lost($0.value, kept?[$0.key], at: path + "." + $0.key) }
  }
  if let sent = sent as? [Any] {
    guard let kept = kept as? [Any], kept.count == sent.count else { return [path] }
    return zip(sent, kept).flatMap { lost($0, $1, at: path + "[]") }
  }
  return (sent as? NSObject) == (kept as? NSObject) ? [] : [path]
}

private func lost(_ sent: Data, _ kept: some Encodable, part: String) throws -> [String] {
  let whole = try #require(json(sent) as? [String: Any])
  return try lost(try #require(whole[part]), json(JSONEncoder().encode(kept)))
}

@Suite struct WireTests {
  @Test func `there are fixtures to read`() {
    #expect(Fixtures.named("event-").count >= 12)
    #expect(Fixtures.named("reply-").count >= 13)
  }

  @Test(arguments: Fixtures.named("event-"))
  func `every event from the hub is read whole`(name: String) throws {
    let data = try Fixtures.data(name)
    switch try Fixtures.event(name) {
    case .projects(let list): #expect(try lost(data, list, part: "data") == [])
    case .session(_, let session): #expect(try lost(data, session, part: "data") == [])
    case .cards(_, let ids): #expect(try lost(data, ids, part: "data") == [])
    case .card(_, let item): #expect(try lost(data, item, part: "data") == [])
    case .cardUnreadable: Issue.record("\(name) can't be read")
    case .ready(Desk.all): #expect(name == "event-ready-all")
    case .ready(let project): #expect(name == "event-ready" && !project.isEmpty)
    case .missing(let project): #expect(name == "event-missing" && project == "gone")
    }
  }

  @Test(arguments: Fixtures.named("reply-"))
  func `every reply from the hub is read`(name: String) throws {
    let result = try Fixtures.reply(name)
    if ["reply-newer-desk", "reply-reply-refused"].contains(name) {
      #expect(throws: HubError.self) { try result.get() }
    } else {
      let whole = try #require(json(Fixtures.data(name)) as? [String: Any])
      #expect(try lost(#require(whole["result"]), json(result.get())) == [])
    }
  }

  @Test func `a refusal says why, and which version the hub speaks`() throws {
    #expect(
      try Fixtures.reply("reply-newer-desk")
        == .failure(HubError(code: "version", message: "The hub speaks desk version 1.", desk: 1)))
    guard case .failure(let refused) = try Fixtures.reply("reply-reply-refused") else {
      throw Unexpected()
    }
    #expect(refused.code == "conflict")
    #expect(refused.message.contains("changed"))
  }

  @Test func `results are read as what they are`() throws {
    func read<T: Decodable>(_ type: T.Type, _ name: String) throws -> T {
      try JSONDecoder().decode(type, from: Fixtures.reply(name).get())
    }
    let sent = try read(CardResult.self, "reply-reply")
    #expect(sent.item.id == "payment")
    #expect(sent.item.thread.last?.choices == [ChoiceRef(id: "card", label: "Card")])
    #expect(sent.duplicate == false)
    #expect(try read(CardResult.self, "reply-decline").item.resolution.state == .open)

    let image = try read(ImageResult.self, "reply-image")
    #expect(image.mime == "image/png")
    #expect(image.data.starts(with: [0x89, 0x50, 0x4e, 0x47]))
    #expect(try read(LinkResult.self, "reply-link").url.hasPrefix("http://127.0.0.1:"))

    let cut = try read(Item.self, "reply-card")
    #expect(cut.isCut)
    #expect(!cut.isBrief)
  }

  @Test func `a brief card comes without its conversation`() throws {
    let brief = try Fixtures.card("brief")
    #expect(brief.isBrief)
    #expect(brief.status == .resolved)
    #expect(brief.thread.isEmpty)
    #expect(brief.createdAt == nil)
    #expect(try !Fixtures.card("question").isBrief)
  }

  @Test func `an open card can come brief too, and keeps its own status`() throws {
    let item = try Fixtures.card("brief-open")
    #expect(item.isBrief)
    #expect(item.status == .needsAgent)
    #expect(item.resolution.state == .open)
    #expect(item.ownerGone)
  }

  @Test(arguments: [("", false), (#""ownerGone": false,"#, false), (#""ownerGone": true,"#, true)])
  func `a brief card says its session is gone, if it says so; also in a reply`(
    field: String, gone: Bool
  ) throws {
    var card = try #require(
      (json(Fixtures.data("event-card-brief")) as? [String: Any])?["data"] as? [String: Any])
    card["ownerGone"] = nil
    let text = String(decoding: try JSONSerialization.data(withJSONObject: card), as: UTF8.self)
    let line = #"{"t":"reply","id":1,"ok":true,"result":{"item":{\#(field)\#(text.dropFirst())}}"#
    guard case .reply(_, let result) = try HubMessage(line: Data(line.utf8)) else {
      throw Unexpected()
    }
    let item = try JSONDecoder().decode(CardResult.self, from: result.get()).item
    #expect(item.isBrief)
    #expect(item.ownerGone == gone)
  }

  @Test func `a whole card without its conversation is not a card`() throws {
    var card = try #require(
      (json(Fixtures.data("event-card-question")) as? [String: Any])?["data"] as? [String: Any])
    card["thread"] = nil
    let data = try JSONSerialization.data(withJSONObject: card)
    #expect(throws: DecodingError.self) { try JSONDecoder().decode(Item.self, from: data) }
  }

  @Test func `words and fields from a later hub don't stop a card`() throws {
    let text = String(decoding: try Fixtures.data("event-card-question"), as: UTF8.self)
      .replacing("\"kind\": \"question\"", with: "\"kind\": \"riddle\", \"mood\": {\"a\": [1]}")
      .replacing("\"event\": \"post\"", with: "\"event\": \"sing\"")
    guard case .event(.card(_, let item)) = try HubMessage(line: Data(text.utf8)) else {
      throw Unexpected()
    }
    #expect(item.kind == .other)
    #expect(item.thread.first?.event == .other)
    #expect(item.thread.last?.event == .reply)
  }

  @Test func `messages this app does not know are passed over`() throws {
    #expect(try HubMessage(line: Data(#"{"t":"event","event":"weather","data":1}"#.utf8)) == nil)
    #expect(try HubMessage(line: Data(#"{"t":"push","pushId":1}"#.utf8)) == nil)
    #expect(throws: (any Error).self) { try HubMessage(line: Data("not json".utf8)) }
  }

  @Test(arguments: [(#"{"id":"a","kind":7}"#, "a"), (#"{"kind":"question"}"#, nil), ("1", nil)])
  func `a card that can't be read says which one it is`(card: String, id: String?) throws {
    let line = #"{"t":"event","event":"card","project":"p","data":\#(card)}"#
    #expect(
      try HubMessage(line: Data(line.utf8)) == .event(.cardUnreadable(project: "p", id: id)))
  }

  @Test func `a picture the hub took is known by its id`() throws {
    guard case .reply(_, let result) = try HubMessage(line: Fixtures.data("reply-add-image")) else {
      throw Unexpected()
    }
    let added = try JSONDecoder().decode(AddedImage.self, from: result.get()).attachment
    #expect(added.id == "fedcba9876543210fedcba9876543210")
    #expect(added.name == "page.png")
  }

  /// Each file was taken by the hub's own checks; the app must write the same.
  @Test(arguments: Fixtures.named("request-"))
  func `requests are what the hub takes`(name: String) throws {
    let sent = try #require(json(Fixtures.data(name)) as? [String: Any])
    let id = try #require(sent["id"] as? Int)
    let request = try JSONEncoder().encode(#require(Self.request(name, id: id)))
    #expect(try json(request) as? NSDictionary == sent as NSDictionary)
  }

  private static func request(_ name: String, id: Int) -> DeskRequest? {
    let shop = "0e274ce4f91e7158"
    func act(_ action: DeskAction) -> DeskRequest { .act(id: id, project: shop, action) }
    switch name {
    case "request-newer-desk": return .desk(id: id, version: 999)
    case "request-desk": return .desk(id: id, version: deskVersion)
    case "request-open": return .open(id: id, project: shop)
    case "request-open-all": return .open(id: id, project: Desk.all)
    case "request-open-missing": return .open(id: id, project: "gone")
    case "request-reply":
      return act(
        .reply(
          item: "payment",
          ReplyInput(
            clientId: "b1", text: "For now.", choices: ["card"], optionsVersion: 1, revision: "m2",
            readUpTo: 2)))
    case "request-reply-other":
      return act(.reply(item: "payment", ReplyInput(clientId: "b2", other: "Cash")))
    case "request-reply-verdict":
      return act(.reply(item: "speed", ReplyInput(clientId: "b3", verdict: .acknowledge)))
    case "request-reply-refused":
      return act(
        .reply(
          item: "payment", ReplyInput(clientId: "b4", choices: ["card"], optionsVersion: 9)))
    case "request-decline":
      return act(.resolve(item: "dark-mode", .decline, clientId: "b5"))
    case "request-accept":
      return act(.resolve(item: "dark-mode", .accept, clientId: "b6"))
    case "request-prompt":
      return act(.prompt("Add a CSV export.", pictures: nil, session: nil, clientId: "b7"))
    case "request-prompt-named":
      return act(.prompt("Add a CSV export.", pictures: nil, session: "fedcba9876543210", clientId: "b8"))
    case "request-prompt-picture":
      return act(
        .prompt("", pictures: ["fedcba9876543210fedcba9876543210"], session: nil, clientId: "b9"))
    case "request-reply-picture":
      return act(
        .reply(
          item: "shop-name",
          ReplyInput(clientId: "b10", attachments: ["fedcba9876543210fedcba9876543210"])))
    case "request-add-image":
      return act(.addImage(name: "page.png", base64: "iVBORw0KGgoAAAAA"))
    case "request-remove-image":
      return act(.removeImage(attachment: "fedcba9876543210fedcba9876543210"))
    case "request-image": return act(.image(attachment: "0123456789abcdef0123456789abcdef"))
    case "request-link": return act(.link)
    case "request-later": return act(.later(item: "payment", true))
    case "request-hand-over": return act(.handOver(item: "payment"))
    case "request-deliver-now": return act(.deliverNow)
    case "request-card": return act(.card(item: "shop-name"))
    default: return nil
    }
  }
}
