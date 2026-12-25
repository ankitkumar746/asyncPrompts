import Foundation

public enum HubState: Equatable, Sendable {
  /// The hub is not running.
  case asleep
  /// Connected; the hub has not said yet whether it speaks this app's version.
  case connecting
  case live
  /// The app has to be built again.
  case appTooOld
  /// The hub is from before this app; it is replaced once its sessions have left.
  case hubTooOld
}

/// Who can be asked to do something; `HubLink`, or a stand-in in tests.
@MainActor public protocol HubSending {
  /// The result as JSON (see `DeskAction`). Throws `HubError`.
  func send(_ action: DeskAction, in project: String) async throws -> Data
}

/// The app's connection to the hub. It never starts the hub and never asks
/// whether it is there: it waits for a change in the hub's folder, then tries
/// once. It also tries once when a connection ends that had lasted.
@MainActor public final class HubLink: HubSending {
  public var onState: ((HubState) -> Void)?
  public var onEvent: ((HubEvent) -> Void)?
  public private(set) var state = HubState.asleep {
    didSet { if state != oldValue { onState?(state) } }
  }

  private let path: String
  private let folder: String
  private lazy var watch = FolderWatch(folder) { [weak self] in self?.folderChanged() }
  private var socket: HubSocket?
  /// Counts connections, to tell what a closed one still delivers.
  private var connection = 0
  /// Try once more when this connection ends. The folder changed while it was
  /// open, so a new hub may be there already; or it had lasted.
  private var retry = false
  /// Since when this connection is live.
  private var liveSince: ContinuousClock.Instant?
  /// How long a connection must have been live to be worth another at once. A
  /// hub that hangs up sooner would do so again and again.
  var steady = Duration.seconds(10)

  private var lastId = 0
  /// The id of the `desk` request, until it is answered.
  private var hello: Int?
  /// The id of the last request for every project, until it is answered.
  private var askedForAll: Int?
  private var waiting: [Int: CheckedContinuation<Data, any Error>] = [:]
  private var project: String?

  /// `socket` is the hub's socket file, `folder` the folder it appears in.
  public init(socket: String, folder: String) {
    path = socket
    self.folder = folder
  }
  isolated deinit { socket?.close() }

  /// Connects if the hub is there, and waits for it if not. Call it again to
  /// try at once; that is also the way to notice a folder that was missing.
  public func start() {
    watch.start()
    if socket == nil { connect() }
  }

  public func stop() {
    watch.stop()
    retry = false
    disconnect()
    state = .asleep
  }

  /// Follow the cards of `project` instead of those before. Remembered: the link
  /// itself sends it each time it goes `.live`, so don't call this again then.
  /// Opening the same one again while live sends its cards afresh. With nil the
  /// hub stops telling of the last project, and a new connection asks for none.
  public func open(_ project: String?) {
    self.project = project
    if state == .live { sendOpen(project) }
  }

  public func send(_ action: DeskAction, in project: String) async throws -> Data {
    guard HubSocket.fits(path) else { throw HubError.pathTooLong }
    guard state == .live, let socket else { throw HubError.gone }
    let id = nextId()
    let line = try JSONEncoder().encode(DeskRequest.act(id: id, project: project, action))
    guard line.count <= maxLineBytes else { throw HubError.tooLong }
    return try await withCheckedThrowingContinuation { asked in
      waiting[id] = asked
      socket.send(line)
    }
  }

  // MARK: coming and going

  private func folderChanged() {
    if socket == nil { connect() } else { retry = true }
  }

  private func connect() {
    retry = false
    connection += 1
    socket = HubSocket(path: path) { [weak self, connection] arrivals in
      self?.receive(arrivals, from: connection)
    }
    guard socket != nil else {
      state = .asleep
      return
    }
    let id = nextId()
    hello = id
    request(.desk(id: id, version: deskVersion))
    state = .connecting
  }

  /// The connection is of no more use: `state` says why.
  private func end(_ state: HubState) {
    if let liveSince, .now - liveSince >= steady { retry = true }
    disconnect()
    // The folder may have been replaced since; its watch went with the old one.
    watch.start()
    self.state = state
    if retry { connect() }
  }

  private func disconnect() {
    socket?.close()
    socket = nil
    hello = nil
    liveSince = nil
    let failed = waiting.values
    waiting = [:]
    for asked in failed { asked.resume(throwing: HubError.gone) }
  }

  // MARK: messages

  private func nextId() -> Int {
    lastId += 1
    return lastId
  }

  private func request(_ request: DeskRequest) {
    // Encoding a number and a short text can't fail.
    if let line = try? JSONEncoder().encode(request) { socket?.send(line) }
  }

  private func sendOpen(_ project: String?) {
    let id = nextId()
    askedForAll = project == Desk.all ? id : nil
    request(.open(id: id, project: project))
  }

  /// A hub from before this follows none, and doesn't say that it will.
  private func answeredForAll(_ result: Result<Data, HubError>) {
    struct Answer: Decodable { var all: Bool }
    askedForAll = nil
    let answer = try? JSONDecoder().decode(Answer.self, from: result.get())
    if answer?.all != true { onEvent?(.missing(project: Desk.all)) }
  }

  private func receive(_ arrivals: [HubSocket.Arrival], from connection: Int) {
    for arrival in arrivals {
      // Closed, perhaps by what the app did on the message before this one.
      guard socket != nil, connection == self.connection else { return }
      switch arrival {
      case .message(.event(let event)): onEvent?(event)
      case .message(.reply(let id, let result)) where id == hello: welcomed(result)
      case .message(.reply(let id, let result)) where id == askedForAll: answeredForAll(result)
      case .message(.reply(let id, let result)):
        waiting.removeValue(forKey: id)?.resume(with: result.mapError { $0 })
      // A hub from before the desktop app hangs up on the first message.
      case .ended: end(hello == nil ? .asleep : .hubTooOld)
      }
    }
  }

  private func welcomed(_ result: Result<Data, HubError>) {
    hello = nil
    switch result {
    case .success:
      if let project { sendOpen(project) }
      liveSince = .now
      state = .live
    case .failure(let error) where error.code == "version":
      end((error.desk ?? 0) < deskVersion ? .hubTooOld : .appTooOld)
    case .failure:
      end(.asleep)
    }
  }
}
