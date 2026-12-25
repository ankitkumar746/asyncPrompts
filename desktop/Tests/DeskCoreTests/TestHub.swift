import Darwin
import Foundation
import Synchronization

@testable import DeskCore

struct TestError: Error { let what: String }

/// A new folder, gone again with its owner, or at the end of the tests when
/// something still holds on to that.
final class TempFolder: Sendable {
  private static let left = Mutex<Set<String>>([])
  private static let removesAll: Void = {
    atexit {
      for path in TempFolder.left.withLock({ $0 }) { try? FileManager.default.removeItem(atPath: path) }
    }
  }()
  let path: String
  init() throws {
    let url = FileManager.default.temporaryDirectory.appending(path: "ap-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: false)
    path = url.path
    _ = Self.removesAll
    _ = Self.left.withLock { $0.insert(path) }
  }
  deinit {
    try? FileManager.default.removeItem(atPath: path)
    _ = Self.left.withLock { $0.remove(path) }
  }
}

/// What the app asked, as far as the tests look at it.
struct Asked: Decodable, Equatable {
  struct Action: Decodable, Equatable {
    var `do`: String
    var item: String?
  }
  var t: String
  var id: Int
  var desk: Int?
  var project: String?
  var all: Bool?
  var action: Action?
}

/// Stands in for the hub: listens on a real unix socket, and the test says
/// what is answered.
final class TestHub: Sendable {
  let path: String
  private let listener: Int32
  private let apps: AsyncStream<TestApp>
  /// Every app that connected: kept, because letting go of one hangs up.
  private let accepted = Mutex<[TestApp]>([])
  private let stopped = Mutex(false)

  /// How many times an app has connected.
  var connected: Int { accepted.withLock { $0.count } }

  init(_ path: String) throws {
    self.path = path
    let listener = socket(AF_UNIX, SOCK_STREAM, 0)
    self.listener = listener
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    guard path.utf8.count < MemoryLayout.size(ofValue: address.sun_path) else {
      throw TestError(what: "path too long")
    }
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path.utf8) }
    let bound = withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        bind(listener, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
      }
    }
    guard bound == 0, listen(listener, 5) == 0 else {
      throw TestError(what: "cannot listen: \(errno)")
    }
    let (apps, arrived) = AsyncStream.makeStream(of: TestApp.self)
    self.apps = apps
    accept(into: arrived)
  }
  deinit { stop() }

  private func accept(into arrived: AsyncStream<TestApp>.Continuation) {
    Thread.detachNewThread { [listener, weak self] in
      while true {
        let fd = Darwin.accept(listener, nil, nil)
        guard fd >= 0 else { break }
        let app = TestApp(fd)
        self?.accepted.withLock { $0.append(app) }
        arrived.yield(app)
      }
      arrived.finish()
    }
  }

  /// The next app to connect.
  func app() async throws -> TestApp {
    for await app in apps { return app }
    throw TestError(what: "the hub has stopped")
  }

  /// The next app to connect, once it has said hello and been welcomed.
  func welcomed() async throws -> TestApp {
    let app = try await app()
    let hello = try await app.asked()
    guard hello.t == "desk" else { throw TestError(what: "no desk message first") }
    app.reply(hello.id, #"{"desk":1}"#)
    return app
  }

  /// Stops listening and takes the socket file away; open connections stay.
  func stop() {
    let again = stopped.withLock { stopped in
      defer { stopped = true }
      return stopped
    }
    if again { return }
    unlink(path)
    close(listener)
  }
}

/// The hub's end of one connection.
final class TestApp: Sendable {
  private let fd: Int32
  private let lines: AsyncStream<Data>
  private let deaf = Mutex(false)

  init(_ fd: Int32) {
    self.fd = fd
    var on: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    let (lines, arrived) = AsyncStream.makeStream(of: Data.self)
    self.lines = lines
    read(into: arrived)
  }
  deinit { close(fd) }

  private func read(into arrived: AsyncStream<Data>.Continuation) {
    Thread.detachNewThread { [fd, weak self] in
      var rest = Data()
      var chunk = [UInt8](repeating: 0, count: 4096)
      while true {
        while self?.deaf.withLock({ $0 }) == true { usleep(5000) }
        let count = Darwin.read(fd, &chunk, chunk.count)
        guard count > 0 else { break }
        rest.append(contentsOf: chunk[..<count])
        while let end = rest.firstIndex(of: 0x0a) {
          arrived.yield(Data(rest[..<end]))
          rest = Data(rest[(end + 1)...])
        }
      }
      arrived.finish()
    }
  }

  /// Stop reading what the app sends, or go on.
  func setDeaf(_ value: Bool) { deaf.withLock { $0 = value } }

  /// The next message from the app; nil once it has hung up.
  func next() async throws -> Asked? {
    for await line in lines { return try JSONDecoder().decode(Asked.self, from: line) }
    return nil
  }

  func asked() async throws -> Asked {
    guard let asked = try await next() else { throw TestError(what: "the app hung up") }
    return asked
  }

  func send(_ text: String) { send(Data(text.utf8)) }

  func send(_ data: Data) {
    data.withUnsafeBytes { bytes in
      var sent = 0
      while sent < bytes.count {
        let count = write(fd, bytes.baseAddress! + sent, bytes.count - sent)
        if count <= 0 { return }
        sent += count
      }
    }
  }

  func reply(_ id: Int, _ result: String) {
    send(#"{"t":"reply","id":\#(id),"ok":true,"result":\#(result)}"# + "\n")
  }

  func refuse(_ id: Int, code: String, desk: Int? = nil) {
    let version = desk.map { #","desk":\#($0)"# } ?? ""
    send(
      #"{"t":"reply","id":\#(id),"ok":false,"error":{"code":"\#(code)","message":"No."\#(version)}}"#
        + "\n")
  }

  func hangUp() { shutdown(fd, SHUT_RDWR) }
}
