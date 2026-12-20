import Foundation

/// Follows the hub for the tab. It opens no project, so no cards are sent or kept.
@MainActor public final class TabModel {
  public var onChange: ((TabStatus) -> Void)?
  public private(set) var status = TabStatus() {
    didSet { if status != oldValue { onChange?(status) } }
  }

  private let link: HubLink?
  /// How long a hub may be away before the tab fades: one that is replaced
  /// after an update is back sooner, and the tab must not blink for it.
  var grace = Duration.seconds(2)
  private var fading: Task<Void, Never>?

  /// `socket` is the hub's socket file, as the build wrote it into the app.
  /// Without one the app was not built right, so it has to be built again.
  public init(socket: String?) {
    guard let socket, !socket.isEmpty else {
      link = nil
      status = TabStatus(hub: .appTooOld)
      return
    }
    let link = HubLink(socket: socket, folder: (socket as NSString).deletingLastPathComponent)
    self.link = link
    link.onState = { [weak self] in self?.changed(to: $0) }
    link.onEvent = { [weak self] event in
      guard case .projects(let projects) = event else { return }
      self?.settle(on: TabStatus(hub: .live, waiting: projects.reduce(0) { $0 + $1.needs }))
    }
  }

  /// Connects if the hub is there. Does nothing when already connected.
  public func start() { link?.start() }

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
