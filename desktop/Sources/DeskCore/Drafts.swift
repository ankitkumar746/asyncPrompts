import Darwin
import Foundation
import Observation
import Synchronization
import os

/// Something sent that is not known to have arrived: an answer to a card, a plain
/// yes or no to closing it, or a message to a session.
struct Attempt: Codable, Equatable {
  var clientId: String
  var answer: ReplyInput?
  var closing: DeskAction.Closing?
  /// Who gets a message that belongs to no card.
  var session: String?

  init(answer: ReplyInput, session: String? = nil) {
    clientId = answer.clientId
    self.answer = answer
    self.session = session
  }
  init(closing: DeskAction.Closing) {
    clientId = UUID().uuidString
    self.closing = closing
  }

  func action(on item: String) -> DeskAction? {
    if item == Drafts.message {
      return .prompt(
        answer?.text ?? "", pictures: answer?.attachments, session: session, clientId: clientId)
    }
    return answer.map { .reply(item: item, $0) }
      ?? closing.map { .resolve(item: item, $0, clientId: clientId) }
  }

  /// The card itself says that this has arrived.
  func isShown(on item: Item) -> Bool {
    item.thread.contains { $0.clientId == clientId }
      || closing == .accept && item.status == .resolved
  }

  func saysTheSame(as other: Attempt) -> Bool {
    var answer = answer
    answer?.clientId = other.clientId
    return answer == other.answer && closing == other.closing && session == other.session
  }
}

/// What can't be read is nil, and doesn't fail what is around it.
struct Readable<Value: Decodable>: Decodable {
  var value: Value?
  init(from decoder: any Decoder) {
    value = try? Value(from: decoder)
    if value == nil { (decoder.userInfo[.skipped] as? Skipped)?.count.withLock { $0 += 1 } }
  }
}

/// How much of a file could not be read: each `Readable` in it counts here.
private final class Skipped: Sendable {
  let count = Mutex(0)
}

extension CodingUserInfoKey {
  fileprivate static let skipped = CodingUserInfoKey(rawValue: "skipped")!
}

/// What the human has not sent yet, per project and card, kept in a file so
/// that it outlives the app. Only what isn't empty is kept.
@MainActor @Observable public final class Drafts {
  private struct Entry: Codable, Equatable {
    var draft = Draft()
    /// The oldest first.
    var attempts: [Attempt] = []

    init() {}
    init(from decoder: any Decoder) throws {
      let from = try decoder.container(keyedBy: CodingKeys.self)
      draft = try from.decodeIfPresent(Draft.self, forKey: .draft) ?? Draft()
      let saved = try from.decodeIfPresent(Readable<[Readable<Attempt>]>.self, forKey: .attempts)
      attempts = saved?.value?.compactMap(\.value) ?? []
    }

    var isEmpty: Bool { draft.isEmpty && attempts.isEmpty }
  }
  /// In place of a card's id: the message you are writing to Claude. No card can
  /// have it, because of the "/".
  nonisolated static let message = "/message"

  /// How many tries without an answer are remembered per card. Beyond it the
  /// oldest is forgotten, and could arrive twice if it is sent once more.
  private static let mostAttempts = 20

  /// By project, then by card.
  private var entries: [String: [String: Entry]] = [:]

  @ObservationIgnored private let file: URL
  @ObservationIgnored private var isSaved = true
  @ObservationIgnored private var saving: Task<Void, Never>?
  /// How long after the last change the file is written.
  @ObservationIgnored var delay = Duration.milliseconds(500)

  /// Starts empty when the file is missing or damaged; a damaged one is moved
  /// aside to `….damaged`, in place of the one before. When only a part can't be
  /// read, the rest is used, and a copy of the file goes there.
  public init(file: URL) {
    self.file = file
    // An error may hold a piece of the file, so none is logged here.
    do {
      let saved = try Data(contentsOf: file)
      let skipped: Int
      (entries, skipped) = try Self.read(saved)
      guard skipped > 0 else { return }
      Self.log.error("\(skipped) parts of the drafts can't be read; their file is copied aside")
      do { try Self.write(saved, to: damaged) } catch { Self.log.error("the copy failed") }
    } catch CocoaError.fileReadNoSuchFile {
      // Nothing was saved yet.
    } catch {
      Self.log.error("the drafts can't be read; their file is moved aside")
      rename(file.path, damaged)
    }
  }

  private var damaged: String { file.path + ".damaged" }

  /// What is in the file and not empty, and how many parts of it can't be read.
  private static func read(_ file: Data) throws -> ([String: [String: Entry]], skipped: Int) {
    typealias Project = Readable<[String: Readable<Entry>]>
    let skipped = Skipped()
    let decoder = JSONDecoder()
    decoder.userInfo[.skipped] = skipped
    let projects = try decoder.decode([String: Project].self, from: file).compactMapValues {
      $0.value?.compactMapValues(\.value).filter { !$0.value.isEmpty }
    }
    return (projects.filter { !$0.value.isEmpty }, skipped.count.withLock { $0 })
  }

  public subscript(project: String, item: String) -> Draft {
    get { entries[project]?[item]?.draft ?? Draft() }
    set { change(project, item) { $0.draft = newValue } }
  }

  // MARK: answers on their way

  func attempts(_ project: String, _ item: String) -> [Attempt] {
    entries[project]?[item]?.attempts ?? []
  }

  /// Written at once: should the app quit before the reply, the next try must
  /// be the same one, or the answer could arrive twice.
  func sending(_ attempt: Attempt, _ project: String, _ item: String) {
    change(project, item) { entry in
      guard !entry.attempts.contains(attempt) else { return }
      entry.attempts = (entry.attempts + [attempt]).suffix(Self.mostAttempts)
    }
    save()
  }

  /// What it said leaves the draft.
  func arrived(_ attempt: Attempt, _ project: String, _ item: String) {
    change(project, item) { entry in
      if let answer = attempt.answer { entry.draft = entry.draft.left(after: answer) }
      entry.attempts.removeAll { $0 == attempt }
    }
  }

  /// The hub did not take it, now or on an earlier try.
  func refused(_ attempt: Attempt, _ project: String, _ item: String) {
    change(project, item) { $0.attempts.removeAll { $0 == attempt } }
  }

  // MARK: cards that leave

  func remove(_ project: String, _ item: String) { change(project, item) { $0 = Entry() } }

  func removeAll(in project: String, except items: Set<String>) {
    for item in entries[project, default: [:]].keys where item != Self.message && !items.contains(item) {
      remove(project, item)
    }
  }

  // MARK: the file

  private func change(_ project: String, _ item: String, _ change: (inout Entry) -> Void) {
    let old = entries[project]?[item] ?? Entry()
    var entry = old
    change(&entry)
    guard entry != old else { return }
    entries[project, default: [:]][item] = entry.isEmpty ? nil : entry
    if entries[project]?.isEmpty == true { entries[project] = nil }
    isSaved = false
    saveSoon()
  }

  private func saveSoon() {
    saving?.cancel()
    saving = Task { [weak self, delay] in
      try? await Task.sleep(for: delay)
      if !Task.isCancelled { self?.save() }
    }
  }

  /// Writes what is not written yet. Call it when the app quits.
  public func save() {
    saving?.cancel()
    saving = nil
    guard !isSaved else { return }
    do {
      let folder = file.deletingLastPathComponent()
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      try Self.write(JSONEncoder().encode(entries), to: file.path)
      isSaved = true
    } catch {
      // Still here, and written with the next change.
      Self.log.error("the drafts can't be saved: \(error, privacy: .private)")
    }
  }

  /// In one step, so that a crash leaves the old file or the new one; and
  /// never readable for anyone else, which `Data.write` can't promise.
  private static func write(_ data: Data, to path: String) throws {
    let new = path + ".new"
    unlink(new)  // left by a crash
    let descriptor = open(new, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0o600)
    guard descriptor >= 0 else { throw POSIXError.last }
    do {
      let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
      try handle.write(contentsOf: data)
      try handle.close()
      guard rename(new, path) == 0 else { throw POSIXError.last }
    } catch {
      unlink(new)
      throw error
    }
  }

  private static let log = Logger(
    subsystem: "io.github.ankitkumar746.asyncprompts", category: "drafts")
}

extension POSIXError {
  fileprivate static var last: POSIXError { POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
}
