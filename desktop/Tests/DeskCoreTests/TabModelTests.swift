import Foundation
import Testing

@testable import DeskCore

/// A model, its hub's folder and everything it reported.
@MainActor private final class Probe {
  let folder: TempFolder
  let model: TabModel
  private(set) var seen: [TabStatus] = []

  init() throws {
    folder = try TempFolder()
    model = TabModel(socket: folder.path + "/hub.sock")
    model.onChange = { [weak self] in self?.seen.append($0) }
  }

  func hub() throws -> TestHub { try TestHub(folder.path + "/hub.sock") }

  func until(_ check: () -> Bool) async throws {
    while !check() { try await Task.sleep(for: .milliseconds(5)) }
  }
  func until(_ status: TabStatus) async throws { try await until { model.status == status } }
}

extension TestApp {
  /// The project list, one project for each number of waiting cards.
  fileprivate func projects(_ needs: Int...) {
    let rows = needs.enumerated().map { index, needs in
      #"{"key":"p\#(index)","name":"p","path":"~/p","session":{"delivery":"poll","listening":false,"activity":"idle"},"needs":\#(needs),"working":7,"resolved":7,"unreadable":false,"pinned":false,"sessions":[]}"#
    }
    send(#"{"t":"event","event":"projects","data":[\#(rows.joined(separator: ","))]}"# + "\n")
  }
}

@MainActor @Suite(.timeLimit(.minutes(1))) struct TabModelTests {
  @Test func `the number is the sum over all projects, and follows every change`() async throws {
    let probe = try Probe()
    let hub = try probe.hub()
    probe.model.start()
    let app = try await hub.welcomed()
    app.projects(2, 0, 3)
    try await probe.until(TabStatus(hub: .live, waiting: 5))
    #expect(probe.model.status.number == 5)
    app.projects(2, 0)
    try await probe.until(TabStatus(hub: .live, waiting: 2))
    app.projects()
    try await probe.until(TabStatus(hub: .live, waiting: 0))
    #expect(probe.model.status.number == nil)
  }

  @Test func `without a hub it is asleep, and wakes when one appears`() async throws {
    let probe = try Probe()
    probe.model.start()
    #expect(probe.model.status == TabStatus())
    let hub = try probe.hub()
    try await hub.welcomed().projects(1)
    try await probe.until(TabStatus(hub: .live, waiting: 1))
  }

  @Test func `a hub that comes straight back never takes the number away`() async throws {
    let probe = try Probe()
    probe.model.grace = .seconds(3)
    let first = try probe.hub()
    probe.model.start()
    let app = try await first.welcomed()
    app.projects(4)
    try await probe.until(TabStatus(hub: .live, waiting: 4))
    let before = probe.seen.count
    first.stop()
    app.hangUp()
    try await Task.sleep(for: .milliseconds(200))
    let second = try probe.hub()
    let again = try await second.welcomed()
    again.projects(6)
    try await probe.until(TabStatus(hub: .live, waiting: 6))
    try await Task.sleep(for: .milliseconds(3200))  // Past the time it would have faded.
    #expect(probe.seen.dropFirst(before) == [TabStatus(hub: .live, waiting: 6)])
  }

  @Test func `once the hub is really gone it fades, and forgets the number`() async throws {
    let probe = try Probe()
    probe.model.grace = .milliseconds(150)
    let first = try probe.hub()
    probe.model.start()
    let app = try await first.welcomed()
    app.projects(4)
    try await probe.until(TabStatus(hub: .live, waiting: 4))
    first.stop()
    app.hangUp()
    try await probe.until(TabStatus())
    // Neither the old number nor a zero may show up before the new one is known.
    let second = try probe.hub()
    let again = try await second.welcomed()
    try await Task.sleep(for: .milliseconds(200))
    again.projects(9)
    try await probe.until(TabStatus(hub: .live, waiting: 9))
    #expect(probe.seen.suffix(2) == [TabStatus(), TabStatus(hub: .live, waiting: 9)])
  }

  @Test func `a new hub that never answers doesn't keep the number up`() async throws {
    let probe = try Probe()
    probe.model.grace = .milliseconds(300)
    let first = try probe.hub()
    probe.model.start()
    let app = try await first.welcomed()
    app.projects(4)
    try await probe.until(TabStatus(hub: .live, waiting: 4))
    first.stop()
    app.hangUp()
    let silent = try probe.hub()
    _ = try await silent.app()
    try await probe.until(TabStatus())
  }

  @Test(arguments: [(0, TabStatus.Hub.hubTooOld), (2, .appTooOld)])
  func `says which side has to be updated`(version: Int, side: TabStatus.Hub) async throws {
    let probe = try Probe()
    let hub = try probe.hub()
    probe.model.start()
    let app = try await hub.app()
    app.refuse(try await app.asked().id, code: "version", desk: version)
    try await probe.until(TabStatus(hub: side))
  }

  @Test func `starting again connects once, and only when it isn't connected`() async throws {
    let probe = try Probe()
    let hub = try probe.hub()
    probe.model.start()
    probe.model.start()
    try await hub.welcomed().projects(1)
    try await probe.until(TabStatus(hub: .live, waiting: 1))
    probe.model.start()
    try await Task.sleep(for: .milliseconds(200))
    #expect(hub.connected == 1)
  }

  @Test func `the cards' window hears everything too, over the same connection`() async throws {
    let probe = try Probe()
    var heard: [HubEvent] = []
    probe.model.onEvent = { heard.append($0) }
    let hub = try probe.hub()
    probe.model.start()
    let app = try await hub.welcomed()
    app.projects(2)
    app.send(#"{"t":"event","event":"ready","project":"p0"}"# + "\n")
    try await probe.until { heard.count == 2 }
    #expect(heard.last == .ready(project: "p0"))
    #expect(probe.model.status.number == 2)
    probe.model.link.open("p0")
    #expect(try await app.asked().project == "p0")
    #expect(hub.connected == 1)
  }

  @Test(arguments: [nil, ""])
  func `an app without a socket path says it must be built again`(socket: String?) {
    let model = TabModel(socket: socket)
    model.start()
    #expect(model.status == TabStatus(hub: .appTooOld))
  }

  @Test(arguments: [
    (TabStatus(), "Starts with your next Claude Code session"),
    (TabStatus(hub: .appTooOld, waiting: 3), "Update: run npm run desktop"),
    (TabStatus(hub: .hubTooOld), "Restart your Claude Code sessions to finish the update"),
    (TabStatus(hub: .live, waiting: 3), nil),
  ])
  func `the menu's first line`(status: TabStatus, note: String?) {
    #expect(status.note == note)
    #expect(status.spoken == note ?? "3 waiting for you")
  }
}
