import Darwin
import Foundation

/// Tells when a file appears in, leaves or moves within a folder, once it has
/// been quiet for a moment. Costs nothing while nothing happens.
@MainActor final class FolderWatch {
  /// Files often change in bursts, and a new socket needs a moment before it answers.
  private static let quiet = DispatchTimeInterval.milliseconds(100)

  private let folder: String
  private let onChange: @MainActor () -> Void
  private var source: (any DispatchSourceFileSystemObject)?
  private var soon: DispatchWorkItem?

  init(_ folder: String, onChange: @escaping @MainActor () -> Void) {
    self.folder = folder
    self.onChange = onChange
  }
  isolated deinit { stop() }

  /// Does nothing when it already watches, or when there is no such folder.
  func start() {
    guard source == nil else { return }
    let descriptor = open(folder, O_EVTONLY | O_DIRECTORY | O_CLOEXEC)
    guard descriptor >= 0 else { return }
    let source = DispatchSource.makeFileSystemObjectSource(
      fileDescriptor: descriptor, eventMask: [.write, .delete, .rename], queue: .main)
    source.setEventHandler { [weak self] in self?.changed() }
    source.setCancelHandler { close(descriptor) }
    source.activate()
    self.source = source
  }

  func stop() {
    soon?.cancel()
    soon = nil
    source?.cancel()
    source = nil
  }

  private func changed() {
    // The folder itself went: look for a new one in its place, after the quiet.
    if source?.data.isDisjoint(with: [.delete, .rename]) == false {
      source?.cancel()
      source = nil
    }
    soon?.cancel()
    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      start()
      onChange()
    }
    soon = work
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.quiet, execute: work)
  }
}
