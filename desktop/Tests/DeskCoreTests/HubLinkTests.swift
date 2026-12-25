import Foundation
import Testing

@testable import DeskCore

/// A link and everything it reported.
@MainActor private final class Probe {
  let folder: TempFolder
  let link: HubLink
  private(set) var states: [HubState] = []
  private(set) var events: [HubEvent] = []

  var socket: String { folder.path + "/hub.sock" }

  init(socket: String? = nil) throws {
    folder = try TempFolder()
    link = HubLink(socket: socket ?? folder.path + "/hub.sock", folder: folder.path)
    link.onState = { [weak self] in self?.states.append($0) }
    link.onEvent = { [weak self] in self?.events.append($0) }
  }

  /// Waits until `check` holds; the suite's time limit ends a wait in vain.
  func until(_ check: () -> Bool) async throws {
    while !check() { try await Task.sleep(for: .milliseconds(5)) }
  }
  func until(_ state: HubState) async throws { try await until { link.state == state } }

  /// What was reported by the time a request got its reply.
  func eventsOnReply() async throws -> [HubEvent] {
    _ = try await link.send(.link, in: "p")
    return events
  }

  /// Started, with `hub` listening and the connection agreed.
  func live(with hub: TestHub) async throws -> TestApp {
    link.start()
    let app = try await hub.welcomed()
    try await until(.live)
    return app
  }
}

/// Long enough for a change in the folder to be noticed, and more.
private func aWhile() async throws { try await Task.sleep(for: .milliseconds(400)) }

/// The code a request fails with; "ok" if it doesn't. Sent at once. Waits in
/// steps, so the time limit can end it when no answer ever comes.
@MainActor private func code(_ link: HubLink, _ action: DeskAction) async throws -> String {
  var code: String?
  Task.immediate {
    do {
      _ = try await link.send(action, in: "p")
      code = "ok"
    } catch {
      code = (error as? HubError)?.code ?? "\(error)"
    }
  }
  while true {
    if let code { return code }
    try await Task.sleep(for: .milliseconds(5))
  }
}

@MainActor @Suite(.timeLimit(.minutes(1))) struct HubLinkTests {
  // MARK: reading

  @Test func `reads a message split across chunks, and two in one chunk`() async throws {
    let probe = try Probe()
    let hub = try TestHub(probe.socket)
    let app = try await probe.live(with: hub)
    let message = Data(#"{"t":"event","event":"ready","project":"café"}"#.utf8)
    // The last cut is in the middle of the é.
    for piece in [message.prefix(20), message.dropFirst(20).prefix(24), message.dropFirst(44)] {
      app.send(Data(piece))
      try await Task.sleep(for: .milliseconds(20))
    }
    #expect(probe.events.isEmpty)
    app.send("\n")
    app.send(
      #"{"t":"event","event":"missing","project":"a"}"# + "\n"
        + #"{"t":"event","event":"ready","project":"b"}"# + "\n")
    try await probe.until { probe.events.count == 3 }
    #expect(
      probe.events == [.ready(project: "café"), .missing(project: "a"), .ready(project: "b")])
  }

  @Test func `a message it can't read, or doesn't know, doesn't end the connection`() async throws {
    let probe = try Probe()
    let hub = try TestHub(probe.socket)
    let app = try await probe.live(with: hub)
    app.send("nonsense\n")
    app.send(#"{"t":"event","event":"card","project":"a","data":{"id":"half a card"}}"# + "\n")
    app.send(#"{"t":"event","event":"weather","data":"sunny"}"# + "\n")
    app.send(#"{"t":"event","event":"ready","project":"a"}"# + "\n")
    try await probe.until { probe.events.count == 2 }
    #expect(
      probe.events == [.cardUnreadable(project: "a", id: "half a card"), .ready(project: "a")])
    #expect(probe.link.state == .live)
  }

  @Test func `a line of 8 MB is read; a longer one ends the connection`() async throws {
    let probe = try Probe()
    let hub = try TestHub(probe.socket)
    let app = try await probe.live(with: hub)
    async let image = probe.link.send(.image(attachment: "x"), in: "p")
    let id = try await app.asked().id
    let start = #"{"t":"reply","id":\#(id),"ok":true,"result":{"mime":"image/png","base64":""#
    let room = maxLineBytes - start.utf8.count - 3
    let base64 = String(repeating: "/", count: room - room % 4)
    await Task.detached { app.send(start + base64 + "\"}}\n") }.value
    let result = try await JSONDecoder().decode(ImageResult.self, from: image)
    #expect(result.data.count == base64.count / 4 * 3)

    await Task.detached { app.send(Data(repeating: 0x61, count: maxLineBytes + 1)) }.value
    try await probe.until(.asleep)
  }

  // MARK: asking

  @Test func `a request gets its own reply when replies come out of order`() async throws {
    let probe = try Probe()
    let hub = try TestHub(probe.socket)
    let app = try await probe.live(with: hub)
    async let first = probe.link.send(.card(item: "one"), in: "p")
    async let second = probe.link.send(.card(item: "two"), in: "p")
    let asked = [try await app.asked(), try await app.asked()]
    for request in asked.reversed() {
      #expect(request.t == "do" && request.project == "p" && request.action?.do == "card")
      app.reply(request.id, #"{"url":"\#(request.action?.item ?? "")"}"#)
    }
    #expect(try await JSONDecoder().decode(LinkResult.self, from: first).url == "one")
    #expect(try await JSONDecoder().decode(LinkResult.self, from: second).url == "two")
  }

  @Test func `a refused request throws the hub's reason`() async throws {
    let probe = try Probe()
    let hub = try TestHub(probe.socket)
    let app = try await probe.live(with: hub)
    async let refused = code(probe.link, .link)
    app.refuse(try await app.asked().id, code: "rate_limited")
    #expect(try await refused == "rate_limited")
    #expect(probe.link.state == .live)
  }

  /// JavaScript can cut an emoji in two; Swift doesn't read the half.
  @Test(arguments: [
    #""ok":true,"result":{"url":"\ud83d"}"#,
    #""ok":false,"error":{"code":"invalid","message":"bad \ud83d"}"#,
    #""ok":false,"error":{"code":"invalid"}"#,
    #""ok":false"#,
    #""error":"none""#,
  ])
  func `a reply that can't be read fails its request instead of leaving it waiting`(
    rest: String
  ) async throws {
    let probe = try Probe()
    let hub = try TestHub(probe.socket)
    let app = try await probe.live(with: hub)
    async let asked = code(probe.link, .link)
    app.send(#"{"t":"reply","id":\#(try await app.asked().id),\#(rest)}"# + "\n")
    #expect(try await asked == "unreadable")
    #expect(probe.link.state == .live)
  }

  @Test func `a change sent before the reply is known when the reply arrives`() async throws {
    let probe = try Probe()
    let hub = try TestHub(probe.socket)
    let app = try await probe.live(with: hub)
    async let known = probe.eventsOnReply()
    let id = try await app.asked().id
    app.send(
      #"{"t":"event","event":"ready","project":"p"}"# + "\n"
        + #"{"t":"reply","id":\#(id),"ok":true,"result":{}}"# + "\n")
    #expect(try await known == [.ready(project: "p")])
  }

  // MARK: the hub comes and goes

  @Test func `asleep with no socket; live after the socket appears`() async throws {
    let probe = try Probe()
    probe.link.start()
    #expect(probe.link.state == .asleep)
    #expect(try await code(probe.link, .link) == "gone")
    let hub = try TestHub(probe.socket)
    let app = try await hub.app()
    let hello = try await app.asked()
    #expect(hello == Asked(t: "desk", id: hello.id, desk: deskVersion))
    try await probe.until(.connecting)
    app.reply(hello.id, #"{"desk":1}"#)
    try await probe.until(.live)
    #expect(probe.states == [.connecting, .live])
  }

  @Test func `a socket file nobody answers on is asleep`() async throws {
    let probe = try Probe()
    let hub = try TestHub(probe.socket)
    let spare = probe.folder.path + "/spare"
    try FileManager.default.linkItem(atPath: probe.socket, toPath: spare)
    hub.stop()
    try FileManager.default.moveItem(atPath: spare, toPath: probe.socket)
    probe.link.start()
    #expect(probe.link.state == .asleep)
    #expect(probe.states.isEmpty)
  }

  @Test func `when the hub goes, waiting requests fail with code "gone" and the state is asleep`()
    async throws
  {
    let probe = try Probe()
    let hub = try TestHub(probe.socket)
    let app = try await probe.live(with: hub)
    async let first = code(probe.link, .link)
    async let second = code(probe.link, .card(item: "a"))
    _ = [try await app.asked(), try await app.asked()]
    hub.stop()
    app.hangUp()
    #expect(try await first == "gone")
    #expect(try await second == "gone")
    #expect(probe.link.state == .asleep)
    #expect(try await code(probe.link, .link) == "gone")
  }

  /// Writing to a closed socket would otherwise stop the whole app.
  @Test func `a request sent just as the hub goes fails like the others`() async throws {
    let probe = try Probe()
    let hub = try TestHub(probe.socket)
    let app = try await probe.live(with: hub)
    app.hangUp()
    #expect(try await code(probe.link, .link) == "gone")
  }

  @Test func `reconnects and opens the same project again`() async throws {
    let probe = try Probe()
    let hub = try TestHub(probe.socket)
    probe.link.open("shop")  // before there is a connection: remembered
    let app = try await probe.live(with: hub)
    var opened = try await app.asked()
    #expect(opened == Asked(t: "open", id: opened.id, project: "shop"))
    probe.link.open("garden")
    probe.link.open("garden")  // again: sent again
    #expect(try await app.asked().project == "garden")
    #expect(try await app.asked().project == "garden")
    hub.stop()
    app.hangUp()
    try await probe.until(.asleep)

    let next = try TestHub(probe.socket)
    let again = try await next.welcomed()
    opened = try await again.asked()
    #expect(opened == Asked(t: "open", id: opened.id, project: "garden"))
    #expect(probe.link.state == .live)
  }

  @Test func `every project is asked for in a way of its own, and an older hub can't`()
    async throws
  {
    let probe = try Probe()
    let hub = try TestHub(probe.socket)
    let app = try await probe.live(with: hub)
    probe.link.open(Desk.all)
    var opened = try await app.asked()
    #expect(opened == Asked(t: "open", id: opened.id, all: true))
    app.reply(opened.id, #"{"all":true}"#)
    probe.link.open(Desk.all)
    opened = try await app.asked()
    #expect(probe.events.isEmpty)
    app.reply(opened.id, "{}")
    try await probe.until { !probe.events.isEmpty }
    #expect(probe.events == [.missing(project: Desk.all)])
  }

  @Test func `with no project to follow, the hub is told to stop`() async throws {
    let probe = try Probe()
    let hub = try TestHub(probe.socket)
    let app = try await probe.live(with: hub)
    probe.link.open("p")
    #expect(try await app.asked().project == "p")
    probe.link.open(nil)
    let stop = try await app.asked()
    #expect(stop == Asked(t: "open", id: stop.id))
  }

  @Test func `with no project to follow, a new connection asks for no cards`() async throws {
    let probe = try Probe()
    let first = try TestHub(probe.socket)
    let app = try await probe.live(with: first)
    probe.link.open("p")
    #expect(try await app.asked().project == "p")
    probe.link.open(nil)
    #expect(try await app.asked().project == nil)
    first.stop()
    app.hangUp()
    try await probe.until(.asleep)
    let again = try await TestHub(probe.socket).welcomed()
    try await probe.until(.live)
    _ = Task { try await probe.link.send(.link, in: "p") }
    #expect(try await again.asked().t == "do")  // The first thing it asks.
  }

  @Test func `a new hub that is there before the old one lets go is found`() async throws {
    let probe = try Probe()
    let old = try TestHub(probe.socket)
    let app = try await probe.live(with: old)
    old.stop()
    let new = try TestHub(probe.socket)
    try await aWhile()  // the change in the folder has been and gone
    app.hangUp()
    _ = try await new.welcomed()
    try await probe.until(.live)
  }

  @Test func `dropped by a hub that goes on, it comes back with the project open again`()
    async throws
  {
    let probe = try Probe()
    probe.link.steady = .zero  // any connection has lasted long enough
    let hub = try TestHub(probe.socket)
    probe.link.open("shop")
    let app = try await probe.live(with: hub)
    #expect(try await app.asked().project == "shop")
    app.hangUp()
    let again = try await hub.welcomed()
    let opened = try await again.asked()
    #expect(opened == Asked(t: "open", id: opened.id, project: "shop"))
    try await probe.until(.live)
    #expect(hub.connected == 2)
  }

  @Test func `the hub really quit: the one retry fails, and the next hub is still found`()
    async throws
  {
    let probe = try Probe()
    probe.link.steady = .zero
    let first = try TestHub(probe.socket)
    let app = try await probe.live(with: first)
    first.stop()
    app.hangUp()
    try await probe.until(.asleep)
    try await aWhile()
    #expect(probe.link.state == .asleep)
    let next = try TestHub(probe.socket)
    _ = try await next.welcomed()
    try await probe.until(.live)
  }

  @Test func `a hub that hangs up straight after the welcome is not tried again`() async throws {
    let probe = try Probe()
    let hub = try TestHub(probe.socket)
    let app = try await probe.live(with: hub)
    app.hangUp()
    try await probe.until(.asleep)
    try await aWhile()
    #expect(hub.connected == 1)
    #expect(probe.link.state == .asleep)
  }

  @Test func `stopped on hearing that the hub went, it doesn't come back`() async throws {
    let probe = try Probe()
    probe.link.steady = .zero
    let hub = try TestHub(probe.socket)
    let app = try await probe.live(with: hub)
    probe.link.onState = { [weak probe] in if $0 == .asleep { probe?.link.stop() } }
    app.hangUp()
    try await probe.until(.asleep)
    try await aWhile()
    #expect(hub.connected == 1)
  }

  @Test func `stop hangs up, fails what waits, and no longer looks for the hub`() async throws {
    let probe = try Probe()
    let hub = try TestHub(probe.socket)
    let app = try await probe.live(with: hub)
    async let waiting = code(probe.link, .link)
    _ = try await app.asked()
    probe.link.stop()
    #expect(try await waiting == "gone")
    #expect(probe.link.state == .asleep)
    #expect(try await app.next() == nil)
    try Data().write(to: URL(filePath: probe.folder.path + "/change"))
    try await aWhile()
    #expect(hub.connected == 1)

    probe.link.start()
    _ = try await hub.welcomed()
    try await probe.until(.live)
  }

  @Test func `a hub that doesn't read holds up neither the app nor stop`() async throws {
    let probe = try Probe()
    let hub = try TestHub(probe.socket)
    let app = try await probe.live(with: hub)
    app.setDeaf(true)
    let long = String(repeating: "x", count: 4_000_000)
    let reply = DeskAction.reply(item: "a", ReplyInput(clientId: "c", text: long))
    async let waiting = code(probe.link, reply)
    try await aWhile()
    app.send(#"{"t":"event","event":"ready","project":"p"}"# + "\n")
    try await probe.until { !probe.events.isEmpty }
    probe.link.stop()
    #expect(try await waiting == "gone")
    app.setDeaf(false)
    #expect(try await app.next() == nil)  // cut off in the middle of the line
  }

  // MARK: versions

  @Test(arguments: [(2, HubState.appTooOld), (0, .hubTooOld)])
  func
    `error "version" with a higher number is appTooOld, with a lower one hubTooOld; neither retries until the folder changes`(
      speaks: Int, expected: HubState
    ) async throws
  {
    let probe = try Probe()
    let hub = try TestHub(probe.socket)
    probe.link.open("shop")
    probe.link.start()
    let app = try await hub.app()
    app.refuse(try await app.asked().id, code: "version", desk: speaks)
    try await probe.until(expected)
    #expect(try await app.next() == nil)  // hung up, without opening the project
    try await aWhile()
    #expect(hub.connected == 1)
    #expect(try await code(probe.link, .link) == "gone")

    try Data().write(to: URL(filePath: probe.folder.path + "/change"))
    _ = try await hub.welcomed()
    try await probe.until(.live)
    #expect(hub.connected == 2)
    #expect(probe.states == [.connecting, expected, .connecting, .live])
  }

  @Test func `a hub that hangs up before its first reply is too old`() async throws {
    let probe = try Probe()
    let hub = try TestHub(probe.socket)
    probe.link.start()
    let app = try await hub.app()
    _ = try await app.asked()
    app.hangUp()
    try await probe.until(.hubTooOld)
    try await aWhile()
    #expect(hub.connected == 1)
  }

  // MARK: the folder and the path

  @Test func `a folder put in place of the old one is watched too`() async throws {
    let probe = try Probe()
    probe.link.start()
    let files = FileManager.default
    try files.moveItem(atPath: probe.folder.path, toPath: probe.folder.path + "-old")
    defer { try? files.removeItem(atPath: probe.folder.path + "-old") }
    try files.createDirectory(atPath: probe.folder.path, withIntermediateDirectories: false)
    try await aWhile()
    let hub = try TestHub(probe.socket)
    _ = try await hub.welcomed()
    try await probe.until(.live)
  }

  @Test func `with no folder it sleeps until started again`() async throws {
    let probe = try Probe()
    try FileManager.default.removeItem(atPath: probe.folder.path)
    probe.link.start()
    #expect(probe.link.state == .asleep)
    try FileManager.default.createDirectory(
      atPath: probe.folder.path, withIntermediateDirectories: false)
    probe.link.start()
    let hub = try TestHub(probe.socket)  // the folder is watched from here on
    _ = try await hub.welcomed()
    try await probe.until(.live)
  }

  @Test func `a socket path macOS would cut is never tried`() async throws {
    let folder = try TempFolder()
    let path = folder.path + "/" + String(repeating: "s", count: 103 - folder.path.utf8.count - 1)
    let hub = try TestHub(path)  // as long as a path can be: 103 bytes
    let tooLong = HubLink(socket: path + "/cut", folder: folder.path)
    tooLong.start()
    #expect(tooLong.state == .asleep)
    #expect(try await code(tooLong, .link) == "path_too_long")

    let longest = HubLink(socket: path, folder: folder.path)
    longest.start()
    _ = try await hub.welcomed()
    #expect(hub.connected == 1)
  }
}
