import Darwin
import Foundation
import os

/// Puts lines together from the pieces a socket delivers.
struct LineBuffer {
  struct TooLong: Error {}

  let limit: Int
  /// The start of a line whose end has not arrived. Never looked through again.
  private var pending = Data()
  /// A long line goes here instead, with what `pending` held so far. nil also when macOS
  /// has no memory for that: then it stays in `pending`.
  private var long: LongLine?

  init(limit: Int) { self.limit = limit }

  /// The lines that `chunk` completes, without their ends and without empty ones.
  mutating func add(_ chunk: UnsafeRawBufferPointer) throws -> [Data] {
    var lines: [Data] = []
    var rest = chunk[...]
    while let end = rest.firstIndex(of: 0x0a) {
      try keep(rest[..<end])
      let line = long?.whole ?? pending
      if !line.isEmpty { lines.append(line) }
      pending = Data()
      long = nil
      rest = rest[(end + 1)...]
    }
    try keep(rest)
    return lines
  }

  private mutating func keep(_ piece: Slice<UnsafeRawBufferPointer>) throws {
    let count = (long?.count ?? pending.count) + piece.count
    guard count <= limit else { throw TooLong() }
    if long == nil, count > LongLine.least, let line = LongLine(limit: limit) {
      pending.withUnsafeBytes { line.add($0[...]) }
      pending = Data()
      long = line
    }
    if let long { long.add(piece) } else { pending.append(contentsOf: piece) }
  }
}

/// A line with a picture in it, up to 8 MB. Not in the app's usual memory: that keeps
/// blocks of this size for later use, also when the line is long gone.
private final class LongLine {
  static let least = 256 * 1024
  private let space: UnsafeMutableRawBufferPointer
  private(set) var count = 0

  /// Only what is written to takes memory. nil when macOS has none.
  init?(limit: Int) {
    let start = mmap(nil, limit, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0)
    guard let start, start != MAP_FAILED else { return nil }
    space = UnsafeMutableRawBufferPointer(start: start, count: limit)
  }
  deinit { munmap(space.baseAddress, space.count) }

  func add(_ piece: Slice<UnsafeRawBufferPointer>) {
    UnsafeMutableRawBufferPointer(rebasing: space[count...]).copyMemory(
      from: UnsafeRawBufferPointer(rebasing: piece))
    count += piece.count
  }

  /// The line, without a copy; it keeps this in memory as long as it lives.
  var whole: Data? {
    space.baseAddress.map {
      Data(bytesNoCopy: $0, count: count, deallocator: .custom { [self] _, _ in _ = self })
    }
  }
}

/// One connection to the hub's socket file. Reading and decoding happen in the
/// background; messages arrive on the main thread, in the order they were sent.
@MainActor final class HubSocket {
  enum Arrival: Sendable {
    case message(HubMessage)
    /// The hub hung up, or sent what can't be a message. Nothing follows.
    case ended
  }

  /// Writing and reading each have a descriptor of their own (of one socket),
  /// so each can be closed by its one user, when that has finished with it.
  private let descriptor: Int32
  /// Writes wait here when the hub is slow to read.
  private let writes = DispatchQueue(label: "asyncPrompts.hub.write", qos: .userInitiated)
  private let reader: any DispatchSourceRead
  private var isClosed = false

  /// nil when nobody answers at `path`.
  init?(path: String, onArrival: @escaping @MainActor ([Arrival]) -> Void) {
    guard let descriptor = Self.connect(to: path) else { return nil }
    let readable = fcntl(descriptor, F_DUPFD_CLOEXEC, 0)
    guard readable >= 0 else {
      Darwin.close(descriptor)
      return nil
    }
    self.descriptor = descriptor
    reader = Self.read(from: readable, onArrival: onArrival)
    reader.activate()
  }

  func send(_ line: Data) {
    guard !isClosed else { return }
    writes.async { [descriptor] in
      // A failure means the hub is gone; the reader says so.
      (line + [0x0a]).withUnsafeBytes { bytes in
        var rest = bytes[...]
        while !rest.isEmpty {
          let next = UnsafeRawBufferPointer(rebasing: rest)
          let count = write(descriptor, next.baseAddress, next.count)
          if count < 0 && errno == EINTR { continue }
          guard count > 0 else { return }
          rest = rest.dropFirst(count)
        }
      }
    }
  }

  func close() {
    guard !isClosed else { return }
    isClosed = true
    reader.cancel()
    shutdown(descriptor, SHUT_RDWR)  // ends a write that waits for the hub
    writes.async { [descriptor] in _ = Darwin.close(descriptor) }
  }

  // MARK: connecting

  /// macOS cuts a longer path without a word, and would connect to another file.
  nonisolated static func fits(_ path: String) -> Bool {
    path.utf8.count < MemoryLayout.size(ofValue: sockaddr_un().sun_path)
  }

  private nonisolated static func connect(to path: String) -> Int32? {
    guard fits(path) else { return nil }
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path.utf8) }

    let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
    guard descriptor >= 0 else { return nil }
    _ = fcntl(descriptor, F_SETFD, FD_CLOEXEC)
    // Writing to a hub that has gone must fail, not stop the app.
    var on: Int32 = 1
    setsockopt(descriptor, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))

    let failed = withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        Darwin.connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) != 0
      }
    }
    if failed {
      Darwin.close(descriptor)
      return nil
    }
    return descriptor
  }

  // MARK: reading, in the background

  private nonisolated static func read(
    from descriptor: Int32, onArrival: @escaping @MainActor ([Arrival]) -> Void
  ) -> any DispatchSourceRead {
    let queue = DispatchQueue(
      label: "asyncPrompts.hub.read", qos: .userInitiated, autoreleaseFrequency: .workItem)
    let source = DispatchSource.makeReadSource(fileDescriptor: descriptor, queue: queue)
    var lines = LineBuffer(limit: maxLineBytes)
    source.setEventHandler { [weak source] in
      let arrived = arrivals(from: descriptor, into: &lines)
      if case .ended = arrived.last { source?.cancel() }
      guard !arrived.isEmpty else { return }
      DispatchQueue.main.async { onArrival(arrived) }
    }
    source.setCancelHandler { Darwin.close(descriptor) }
    return source
  }

  private nonisolated static func arrivals(
    from descriptor: Int32, into lines: inout LineBuffer
  ) -> [Arrival] {
    withUnsafeTemporaryAllocation(byteCount: 64 * 1024, alignment: 1) { space in
      let count = Darwin.read(descriptor, space.baseAddress, space.count)
      if count < 0 && errno == EINTR { return [] }
      guard count > 0 else { return [.ended] }
      do {
        let whole = try lines.add(UnsafeRawBufferPointer(rebasing: space[..<count]))
        return whole.compactMap { message(in: $0).map { .message($0) } }
      } catch {
        return [.ended]
      }
    }
  }

  private nonisolated static let log = Logger(
    subsystem: "io.github.ankitkumar746.asyncprompts", category: "hub")

  /// nil for a message this app can't use: one bad card must not end the connection.
  private nonisolated static func message(in line: Data) -> HubMessage? {
    do {
      return try HubMessage(line: line)
    } catch {
      log.error("a message from the hub can't be read: \(error, privacy: .private)")
      return nil
    }
  }
}
