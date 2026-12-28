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
      verdict: .approve, revision: "m1", pictures: [.test("p1")])
    first["shop", "payment"] = draft
    first["blog", "payment"] = Draft(text: "Another project")
    first.save()

    let second = drafts()
    #expect(second["shop", "payment"] == draft)
    #expect(second["blog", "payment"].text == "Another project")
    #expect(second["shop", "colour"] == Draft())
  }

  @Test(arguments: ["", "not json", "[]"])
  func `a damaged file starts empty, and can be written again`(content: String) throws {
    try Data(content.utf8).write(to: file)
    let first = drafts()
    #expect(first["shop", "payment"] == Draft())
    first["shop", "payment"].text = "Hm"
    first.save()
    #expect(drafts()["shop", "payment"].text == "Hm")

    // Moved aside, once: the next damaged file takes its place.
    let damaged = URL(filePath: file.path + ".damaged")
    #expect(try Data(contentsOf: damaged) == Data(content.utf8))
    try Data("again".utf8).write(to: file)
    #expect(drafts()["shop", "payment"] == Draft())
    #expect(!isWritten)
    #expect(try Data(contentsOf: damaged) == Data("again".utf8))
  }

  @Test func `one entry that can't be read does not take the others with it`() throws {
    let content = #"""
      {"shop":{"payment":{"draft":7},"colour":{"draft":{"text":"Red"}},
        "size":{"draft":{"text":"Big","mood":"good"},"attempts":[7],"later":1}},
       "odd":3,"blog":{"payment":{"draft":{"picks":["a"],"verdict":"approve"}}}}
      """#
    try Data(content.utf8).write(to: file)
    let first = drafts()
    #expect(first["shop", "payment"] == Draft())
    first.save()
    #expect(isWritten)
    first["shop", "payment"].text = "Hm"
    first.save()
    let second = drafts()
    #expect(second["shop", "colour"] == Draft(text: "Red"))
    #expect(second["shop", "size"] == Draft(text: "Big"))
    #expect(second["blog", "payment"] == Draft(picks: ["a"], verdict: .approve))
    #expect(second["shop", "payment"].text == "Hm")
  }

  @Test(arguments: [
    #"{"draft":7}"#, #"{"draft":{"text":"Hm"},"attempts":[7]}"#,
    #"{"draft":{"text":"Hm"},"attempts":7}"#, #"{"draft":{"text":"Hm","verdict":"later"}}"#,
  ])
  func `what can't be read is kept in a copy, for the user alone`(entry: String) throws {
    let content = Data(#"{"shop":{"payment":\#(entry),"colour":{"draft":{"text":"Red"}}}}"#.utf8)
    try content.write(to: file)
    let first = drafts()
    #expect(first["shop", "colour"].text == "Red")
    first["shop", "colour"].text = "Blue"
    first.save()
    let copy = file.path + ".damaged"
    #expect(try Data(contentsOf: URL(filePath: copy)) == content)
    let mode = try FileManager.default.attributesOfItem(atPath: copy)[.posixPermissions]
    #expect(mode as? Int == 0o600)
    // Now everything in the file can be read, so the copy is not replaced.
    _ = drafts()
    #expect(try Data(contentsOf: URL(filePath: copy)) == content)
  }

  @Test func `a file that can be read whole gets no copy`() throws {
    let content = #"{"shop":{"size":{"draft":{"text":"Big","mood":"good"},"later":1}}}"#
    try Data(content.utf8).write(to: file)
    #expect(drafts()["shop", "size"].text == "Big")
    #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path) == ["drafts.json"])
  }

  @Test func `a verdict this app doesn't know is left out, and the text stays`() throws {
    let content = #"{"shop":{"size":{"draft":{"text":"Big","verdict":"later"}}}}"#
    try Data(content.utf8).write(to: file)
    #expect(drafts()["shop", "size"] == Draft(text: "Big"))
  }

  @Test func `an empty entry in the file goes with the next change`() throws {
    let content = #"{"shop":{"payment":{"draft":{"optionsVersion":3}}},"blog":{}}"#
    try Data(content.utf8).write(to: file)
    let first = drafts()
    first["shop", "size"].text = "Big"
    first["shop", "size"].text = ""
    first.save()
    #expect(try String(contentsOf: file, encoding: .utf8) == "{}")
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

  @Test func `only the last of several changes starts the wait`() async throws {
    let first = drafts()
    first.delay = .milliseconds(1)
    first["shop", "payment"].text = "H"
    first.delay = .seconds(60)
    first["shop", "payment"].text = "Hm"
    try await Task.sleep(for: .milliseconds(100))
    #expect(!isWritten)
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
    let first = drafts()
    // A folder is in the file's place.
    try FileManager.default.createDirectory(at: file, withIntermediateDirectories: false)
    first["shop", "payment"].text = "Hm"
    first.save()
    #expect(first["shop", "payment"].text == "Hm")
    try FileManager.default.removeItem(at: file)
    first.save()
    #expect(drafts()["shop", "payment"].text == "Hm")
  }
}
