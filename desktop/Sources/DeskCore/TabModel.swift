import Foundation

/// Follows the hub for the tab. Its connection is the app's only one: the cards'
/// window asks over `link` and hears through `onEvent`.
@MainActor public final class TabModel {
  public var onChange: ((TabStatus) -> Void)?
  public private(set) var status = TabStatus() {
    didSet { if status != oldValue { onChange?(status) } }
  }

  /// What the hub says, once the tab has taken its number from it.
  public var onEvent: ((HubEvent) -> Void)?
  public let link: HubLink
  private let hasSocket: Bool
  /// How long a hub may be away before the tab fades: one that is replaced
  /// after an update is back sooner, and the tab must not blink for it.
  var grace = Duration.seconds(2)
  private var fading: Task<Void, Never>?

  /// `socket` is the hub's socket file, as the build wrote it into the app.
  /// Without one the app was not built right, so it has to be built again.
  public init(socket: String?) {
    let socket = socket ?? ""
    hasSocket = !socket.isEmpty
    link = HubLink(socket: socket, folder: (socket as NSString).deletingLastPathComponent)
    guard hasSocket else {
      status = TabStatus(hub: .appTooOld)
      return
    }
    link.onState = { [weak self] in self?.changed(to: $0) }
    link.onEvent = { [weak self] event in
      if case .projects(let projects) = event {
        self?.settle(on: TabStatus(hub: .live, waiting: projects.reduce(0) { $0 + $1.needs }))
      }
      self?.onEvent?(event)
    }
  }

  /// Connects if the hub is there. Does nothing when already connected.
  public func start() { if hasSocket { link.start() } }

  private func changed(to state: HubState) {
    switch state {
    case .connecting, .live: break  // Nothing is known until the project list arrives.
    case .appTooOld: settle(on: TabStatus(hub: .appTooOld))
    case .hubTooOld: settle(on: TabStatus(hub: .hubTooOld))
    case .asleep where status.hub == .live: fadeSoon()
    case .asleep: settle(on: TabStatus())
    }
  }

  private func settle(on status: TabStatus) {
    fading?.cancel()
    fading = nil
    self.status = status
  }

  /// Once, unless a hub's project list arrives before.
  private func fadeSoon() {
    guard fading == nil else { return }
    fading = Task { [weak self, grace] in
      try? await Task.sleep(for: grace)
      if !Task.isCancelled { self?.settle(on: TabStatus()) }
    }
  }
}
