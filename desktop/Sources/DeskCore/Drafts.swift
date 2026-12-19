import Darwin
import Foundation
import Observation
import os

/// The last answer to a card that was sent and is not known to have arrived.
struct Attempt: Codable, Equatable {
  var clientId: String
  /// Agreed to close the card, or not; nil for an answer.
  var closing: DeskAction.Closing?
  /// The draft as it was sent.
  var draft: Draft
}

/// What the human has not sent yet, per project and card, kept in a file so
/// that it outlives the app. Only what isn't empty is kept.
@MainActor @Observable public final class Drafts {
  private struct Entry: Codable, Equatable {
    var draft = Draft()
    var attempt: Attempt?
  }
  /// By project, then by card.
  private var entries: [String: [String: Entry]]

  @ObservationIgnored private let file: URL
  @ObservationIgnored private var isSaved = true
  @ObservationIgnored private var saving: Task<Void, Never>?
  /// How long after the last change the file is written.
  @ObservationIgnored var delay = Duration.milliseconds(500)

  /// Starts empty when the file is missing or damaged.
  public init(file: URL) {
    self.file = file
    let saved = try? JSONDecoder().decode(
      [String: [String: Entry]].self, from: Data(contentsOf: file))
    entries = saved ?? [:]
  }

  public subscript(project: String, item: String) -> Draft {
    get { entries[project]?[item]?.draft ?? Draft() }
    set { change(project, item) { $0.draft = newValue } }
  }

  // MARK: answers on their way

  func attempt(_ project: String, _ item: String) -> Attempt? { entries[project]?[item]?.attempt }

  /// Written at once: should the app quit before the reply, the next try must
  /// be the same one, or the answer could arrive twice.
  func sending(_ attempt: Attempt, _ project: String, _ item: String) {
    change(project, item) { $0.attempt = attempt }
    save()
  }

  /// The last attempt has arrived: only what changed since stays.
  func arrived(_ project: String, _ item: String) {
    change(project, item) { entry in
      guard let attempt = entry.attempt else { return }
      entry.draft = entry.draft.left(after: attempt.draft)
      entry.attempt = nil
    }
  }

  // MARK: cards that leave

  func remove(_ project: String, _ item: String) { change(project, item) { $0 = Entry() } }

  func removeAll(in project: String, except items: Set<String>) {
    for item in entries[project, default: [:]].keys where !items.contains(item) {
      remove(project, item)
    }
  }

  // MARK: the file

  private func change(_ project: String, _ item: String, _ change: (inout Entry) -> Void) {
    let old = entries[project]?[item] ?? Entry()
    var entry = old
    change(&entry)
    guard entry != old else { return }
    let isEmpty = entry.draft.isEmpty && entry.attempt == nil
    entries[project, default: [:]][item] = isEmpty ? nil : entry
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
      try write(JSONEncoder().encode(entries))
      isSaved = true
    } catch {
      // Still here, and written with the next change.
      Self.log.error("the drafts can't be saved: \(error, privacy: .private)")
    }
  }

  /// In one step, so that a crash leaves the old file or the new one; and
  /// never readable for anyone else, which `Data.write` can't promise.
  private func write(_ data: Data) throws {
    let folder = file.deletingLastPathComponent()
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let new = file.path + ".new"
    unlink(new)  // left by a crash
    let descriptor = open(new, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0o600)
    guard descriptor >= 0 else { throw POSIXError.last }
    do {
      let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
      try handle.write(contentsOf: data)
      try handle.close()
      guard rename(new, file.path) == 0 else { throw POSIXError.last }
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
