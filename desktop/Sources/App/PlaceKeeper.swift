import AppKit
import DeskCore
import SwiftUI

/// Lies in a text that scrolls: has it begin where you left it, and says how far
/// down it is from then on.
struct PlaceKeeper: NSViewRepresentable {
  let start: CGFloat
  let keep: (CGFloat) -> Void

  func makeNSView(context: Context) -> KeeperView { KeeperView(start: start) }
  func updateNSView(_ view: KeeperView, context: Context) { view.keep = keep }
  static func dismantleNSView(_ view: KeeperView, coordinator: ()) { view.end() }
}

final class KeeperView: NSView {
  fileprivate var keep: (CGFloat) -> Void = { _ in }
  /// Where it should be, while the text is still too short: its pictures and
  /// messages come bit by bit.
  private var goal: CGFloat?
  private weak var scroller: NSScrollView?
  /// Longer than any picture takes. What makes the text longer after that is new.
  private static let patience = Duration.seconds(3)

  fileprivate init(start: CGFloat) {
    goal = start > 0 ? start : nil
    super.init(frame: .zero)
  }
  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    guard window != nil else { return end() }
    guard scroller == nil, let found = enclosingScrollView, let text = found.documentView else {
      return
    }
    scroller = found
    found.contentView.postsBoundsChangedNotifications = true
    text.postsFrameChangedNotifications = true
    let center = NotificationCenter.default
    center.addObserver(
      self, selector: #selector(moved), name: NSView.boundsDidChangeNotification,
      object: found.contentView)
    center.addObserver(
      self, selector: #selector(grew), name: NSView.frameDidChangeNotification, object: text)
    center.addObserver(
      self, selector: #selector(takenOver), name: NSScrollView.didLiveScrollNotification,
      object: found)
    guard goal != nil else { return }
    grew()
    Task { [weak self] in
      let start = ContinuousClock.now
      // SwiftUI may put a new scroll view back to its top once more, so it must
      // stay there for some frames.
      var framesThere = 0
      while framesThere < 4, .now - start < Self.patience {
        try? await Task.sleep(for: .milliseconds(16))
        guard let self, goal != nil else { return }
        framesThere = isThere ? framesThere + 1 : 0
        grew()
      }
      self?.takenOver()
    }
  }

  fileprivate func end() {
    NotificationCenter.default.removeObserver(self)
    scroller = nil
  }

  @objc private func grew() {
    guard let goal, let scroller, let text = scroller.documentView else { return }
    let seen = scroller.contentView.bounds
    guard seen.height > 1 else { return }
    let end = max(0, text.frame.height - seen.height)
    let place = min(goal, end)
    if abs(place - seen.minY) > 0.5 {
      scroller.contentView.scroll(to: NSPoint(x: seen.minX, y: place))
      scroller.reflectScrolledClipView(scroller.contentView)
    }
  }

  private var isThere: Bool {
    guard let goal, let scroller else { return false }
    return abs(scroller.contentView.bounds.minY - goal) <= 0.5
  }

  /// You scroll it yourself, or it won't get there any more.
  @objc private func takenOver() {
    guard goal != nil else { return }
    goal = nil
    moved()
  }

  @objc private func moved() {
    guard goal == nil, let scroller else { return }
    keep(scroller.contentView.bounds.minY)
  }
}

extension WindowParts {
  /// For the text of a card that is read here.
  func keeper(of id: String, _ reader: Reader) -> PlaceKeeper {
    let project = board.desk.current
    return PlaceKeeper(start: board.place(in: id, reader)) { [board] in
      // Its view goes a little later than the card you turned away from, or than
      // the project it belongs to.
      guard board.desk.current == project,
        reader != .stack || board.slots.first?.item.id == id
      else { return }
      board.reads(id, at: $0, in: reader)
    }
  }

  // MARK: the list

  /// How far down the list is; nil: at its top, or not laid out.
  var listPlace: ListPlace? {
    if let returning { return returning }
    guard under > 0, let top = places[.list]?.minY else { return nil }
    let first = board.sections.lazy.flatMap(\.items).first {
      laidOut[$0.id] != nil && (places[.card($0.id)]?.maxY ?? 0) > top + 1
    }
    return first.flatMap { item in
      places[.card(item.id)].map { ListPlace(card: item.id, above: top - $0.minY) }
    }
  }

  /// Brings the list back to where it was. `scroll` has the card laid out, at the
  /// list's upper edge; only then is it known where it lies.
  func goBack(to place: ListPlace, scroll: (String) -> Void) {
    returning = place
    scroll(place.card)
    comingBack?.cancel()
    comingBack = Task { [weak self] in
      for _ in 1...20 {
        try? await Task.sleep(for: .milliseconds(16))
        guard let self, !Task.isCancelled else { return }
        guard laidOut[place.card] != nil, let top = places[.list]?.minY,
          let now = places[.card(place.card)]?.minY
        else { continue }
        let off = now - (top - place.above)
        if abs(off) < 1 { break }
        moveList(off)
      }
      self?.returning = nil
    }
  }

  func stopGoingBack() {
    comingBack?.cancel()
    returning = nil
  }
}
