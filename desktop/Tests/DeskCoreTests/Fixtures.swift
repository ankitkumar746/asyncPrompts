import Foundation

@testable import DeskCore

/// The messages in `Tests/fixtures`, which the hub's own code wrote
/// (scripts/desktop-fixtures.test.ts).
enum Fixtures {
  static let folder = URL(filePath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().appending(path: "fixtures")

  static let names: [String] = {
    let files = try? FileManager.default.contentsOfDirectory(atPath: folder.path)
    return (files ?? []).filter { $0.hasSuffix(".json") }.map { String($0.dropLast(5)) }.sorted()
  }()

  static func named(_ start: String) -> [String] { names.filter { $0.hasPrefix(start) } }

  static func data(_ name: String) throws -> Data {
    try Data(contentsOf: folder.appending(path: name + ".json"))
  }

  static func event(_ name: String) throws -> HubEvent {
    guard case .event(let event) = try HubMessage(line: data(name)) else { throw Unexpected() }
    return event
  }

  static func card(_ kind: String) throws -> Item {
    guard case .card(_, let item) = try event("event-card-" + kind) else { throw Unexpected() }
    return item
  }

  static func reply(_ name: String) throws -> Result<Data, HubError> {
    guard case .reply(_, let result) = try HubMessage(line: data(name)) else { throw Unexpected() }
    return result
  }
}

struct Unexpected: Error {}

extension Fixtures {
  /// The suggestion before anyone answered it, and before Claude proposed to close it.
  static func openSuggestion() throws -> Item {
    var item = try card("suggestion")
    item.resolution = Resolution(state: .open)
    item.thread = [item.thread[0]]
    return item
  }
}
