import Foundation
import Testing

@testable import DeskCore

@MainActor @Suite(.timeLimit(.minutes(1))) struct DraftsTests {
  private let folder: TempFolder
  private let file: URL

  init() throws {
    folder = try TempFolder()
    file = URL(filePath: folder.path).appending(path: "drafts.json")
  }

  private func drafts() -> Drafts {
    let drafts = Drafts(file: file)
    drafts.delay = .seconds(60)  // longer than any test: only `save` writes
    return drafts
  }

  private var isWritten: Bool { FileManager.default.fileExists(atPath: file.path) }

  @Test func `drafts survive a restart`() {
    let first = drafts()
    let draft = Draft(
      picks: ["a", Answer.other], other: "Cash", text: "Hm 🙂", optionsVersion: 3,
      verdict: .approve, revision: "m1")
    first["shop", "payment"] = draft
    first["blog", "payment"] = Draft(text: "Another project")
    first.save()

    let second = drafts()
    #expect(second["shop", "payment"] == draft)
    #expect(second["blog", "payment"].text == "Another project")
    #expect(second["shop", "colour"] == Draft())
  }

  @Test(arguments: ["", "not json", "[]", #"{"shop":{"payment":{"draft":7}}}"#])
  func `a damaged file starts empty, and can be written again`(content: String) throws {
    try Data(content.utf8).write(to: file)
    let first = drafts()
    #expect(first["shop", "payment"] == Draft())
    first["shop", "payment"].text = "Hm"
    first.save()
    #expect(drafts()["shop", "payment"].text == "Hm")
  }

  @Test func `what is empty is not kept`() throws {
    let first = drafts()
    first["shop", "payment"].text = "Hm"
    first["shop", "payment"].text = ""
    first["shop", "colour"] = Draft(optionsVersion: 2)
    first["shop", "colour"].other = "Red"
    first["shop", "colour"].other = ""
    first.save()
    #expect(try String(contentsOf: file, encoding: .utf8) == "{}")
  }

  @Test func `only the user can read the file, and nothing is left beside it`() throws {
    let first = drafts()
    first["shop", "payment"].text = "Hm"
    first.save()
    first["shop", "payment"].text = "Hm, yes"
    first.save()
    let mode = try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions]
    #expect(mode as? Int == 0o600)
    #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path) == ["drafts.json"])
  }

  @Test func `the folder is made when it is missing`() {
    let deep = URL(filePath: folder.path).appending(path: "a/b/drafts.json")
    let first = Drafts(file: deep)
    first["shop", "payment"].text = "Hm"
    first.save()
    #expect(Drafts(file: deep)["shop", "payment"].text == "Hm")
  }

  @Test func `a change is written by itself, later and not at once`() async throws {
    let first = drafts()
    first["shop", "payment"].text = "H"
    #expect(!isWritten)
    first.delay = .milliseconds(1)
    first["shop", "payment"].text = "Hm"
    #expect(!isWritten)
    while !isWritten { try await Task.sleep(for: .milliseconds(5)) }
    #expect(drafts()["shop", "payment"].text == "Hm")
  }

  @Test func `without a change nothing is written`() throws {
    let first = drafts()
    first.save()
    #expect(!isWritten)
    first["shop", "payment"].text = "Hm"
    first.save()
    try FileManager.default.removeItem(at: file)
    first["shop", "payment"].text = "Hm"
    first.save()
    #expect(!isWritten)
  }

  @Test func `what could not be written is tried again`() throws {
    // A folder is in the file's place.
    try FileManager.default.createDirectory(at: file, withIntermediateDirectories: false)
    let first = drafts()
    first["shop", "payment"].text = "Hm"
    first.save()
    #expect(first["shop", "payment"].text == "Hm")
    try FileManager.default.removeItem(at: file)
    first.save()
    #expect(drafts()["shop", "payment"].text == "Hm")
  }
}
