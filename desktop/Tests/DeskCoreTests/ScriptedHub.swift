import Foundation

@testable import DeskCore

/// Answers each request at once, as the test says, and keeps what was asked.
@MainActor final class ScriptedHub: HubSending {
  private(set) var asked: [DeskAction] = []
  /// The project of each.
  private(set) var projects: [String] = []
  var answer: (DeskAction) throws -> String = { _ in throw HubError(code: "gone", message: "") }

  /// Happens between the question and the answer.
  var whileAsked: () -> Void = {}

  func send(_ action: DeskAction, in project: String) async throws -> Data {
    asked.append(action)
    projects.append(project)
    whileAsked()
    return Data(try answer(action).utf8)
  }
}

extension AttachmentRef {
  static func test(_ id: String) -> AttachmentRef {
    AttachmentRef(id: id, name: "\(id).png", mime: "image/png", size: 12)
  }
}

/// A desk in a folder of its own, with a project to show.
@MainActor final class TestDesk {
  static let project = "shop"
  let folder: TempFolder
  let hub = ScriptedHub()
  let desk: Desk

  init() throws {
    folder = try TempFolder()
    let file = URL(filePath: folder.path).appending(path: "drafts.json")
    desk = Desk(hub: hub, drafts: Drafts(file: file))
  }

  static func card(
    of kind: String = "question", _ id: String, _ change: (inout Item) -> Void = { _ in }
  ) throws -> Item {
    var item = kind == "suggestion" ? try Fixtures.openSuggestion() : try Fixtures.card(kind)
    item.id = id
    item.pinned = nil
    if !item.isBrief { item.status = .needsHuman }
    change(&item)
    return item
  }

  /// A question nobody has answered yet; `card` gives one Claude has replied on.
  static func fresh(_ id: String, _ change: (inout Item) -> Void = { _ in }) throws -> Item {
    try card(id) {
      $0.thread = [$0.thread[0]]
      $0.agentPriority = nil
      $0.resolution = Resolution(state: .open)
      change(&$0)
    }
  }

  static func events(_ items: [Item], in project: String = project) -> [HubEvent] {
    [.cards(project: project, ids: items.map(\.id))]
      + items.map { .card(project: project, $0) } + [.ready(project: project)]
  }

  static func summary(
    _ key: String, needs: Int = 0, _ change: (inout ProjectSummary) -> Void = { _ in }
  ) -> ProjectSummary {
    var project = ProjectSummary(
      key: key, name: key, path: "~/" + key,
      session: .init(delivery: .poll, listening: false, activity: .idle), needs: needs, working: 0,
      resolved: 0, unreadable: false, pinned: false, sessions: [])
    change(&project)
    return project
  }
}
