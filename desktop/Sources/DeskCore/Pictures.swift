import CoreGraphics
import Foundation
import Observation

/// The pictures of the cards on screen. Asks the hub for one at a time, because each
/// can be 7 MB on its way, and holds little: two in full size, some older ones small.
@MainActor @Observable public final class Pictures {
  public struct Key: Hashable, Sendable {
    let project: String
    public let attachment: String
    public init(project: String, attachment: String) {
      self.project = project
      self.attachment = attachment
    }
  }
  public enum Shown {
    /// With the picture's size, if it was here before.
    case loading(CGSize?)
    case picture(CGImage, size: CGSize)
    case failed(PictureProblem)
  }

  /// The most a picture takes up in a card, in points: as wide as the card's text,
  /// and as high as on the web page.
  static let box = CGSize(width: 756, height: 320)
  /// How large one of this size is shown, in points.
  public static func fit(_ size: CGSize) -> CGSize { PictureFile.fit(size, into: box) }

  /// The longer side of a small one, in pixels.
  static let smallSide = 360
  static let mostSmall = 12

  private var full = Shelf(most: 2)
  private var small = Shelf(most: mostSmall)
  private var problems: [Key: PictureProblem] = [:]
  /// The size of every picture that was here: a few bytes each, kept so that its
  /// place has the right shape when it comes again.
  private var sizes: [Key: CGSize] = [:]

  /// How many views show each picture.
  @ObservationIgnored private var views: [Key: Int] = [:]
  /// What is still to come, with the screen's scale; the first one was asked for.
  @ObservationIgnored private var wanted: [(key: Key, scale: CGFloat, small: Bool)] = []
  @ObservationIgnored private var isAsking = false

  private let hub: any HubSending
  public init(hub: any HubSending) { self.hub = hub }

  /// How many pictures are here, large and small.
  public var held: Int { full.items.count + small.items.count }

  /// Lets go of every picture. For when the cards are closed: a view that is still
  /// there stays empty until it is looked at again.
  public func clear() {
    full.items = []
    small.items = []
    problems = [:]
    wanted = []
  }

  // MARK: what views say and see

  public func shown(_ key: Key) -> Shown {
    if let image = full[key] ?? small[key], let size = sizes[key] {
      return .picture(image, size: size)
    }
    if let problem = problems[key] { return .failed(problem) }
    return .loading(sizes[key])
  }

  public func appeared(_ key: Key) { views[key, default: 0] += 1 }
  public func isInAView(_ key: Key) -> Bool { views[key] != nil }

  /// Without a view there is no need for the picture, unless it is one of the last two.
  public func disappeared(_ key: Key) {
    views[key, default: 1] -= 1
    guard views[key] == 0 else { return }
    views[key] = nil
    small.remove(key)
    problems[key] = nil
    wanted.removeAll { $0.key == key }
  }

  /// The picture came into sight: it is wanted in full size. One that failed is not
  /// asked for again by itself. `small`: one that is never shown larger than a stamp.
  public func look(at key: Key, scale: CGFloat, small isSmall: Bool = false) {
    if let image = full[key] {
      if full.items.last?.key != key { full.put(image, for: key) }
      return
    }
    if isSmall, small[key] != nil { return }
    guard problems[key] == nil, !wanted.contains(where: { $0.key == key }) else { return }
    wanted.append((key, scale, isSmall))
    ask()
  }

  /// It left the screen: not asked for if it hasn't come yet, since others are waited for.
  public func lookAway(from key: Key) {
    if views[key, default: 0] < 2 { wanted.removeAll { $0.key == key } }
  }

  public func retry(_ key: Key, scale: CGFloat, small: Bool = false) {
    problems[key] = nil
    look(at: key, scale: scale, small: small)
  }

  /// The most pixels of an enlarged one: a photo of a whole MacBook screen. 24 MB.
  static let mostLarge: CGFloat = 6_000_000

  /// The picture with all its pixels, or as many as a screen has. Not kept here:
  /// whoever shows it lets go of it. nil when it can't be had.
  public func large(_ key: Key) async -> CGImage? {
    guard let reply = try? await hub.send(.image(attachment: key.attachment), in: key.project)
    else { return nil }
    return try? await PictureFile.read(reply, most: Self.mostLarge).image
  }

  // MARK: asking

  private func ask() {
    guard !isAsking, !wanted.isEmpty else { return }
    isAsking = true
    Task.immediate {
      while let (key, scale, isSmall) = wanted.first {
        // Meanwhile nobody may want it any more; then the next one is first already.
        guard let result = await load(key, scale: scale, small: isSmall),
          let place = wanted.firstIndex(where: { $0.key == key })
        else { continue }
        wanted.remove(at: place)
        switch result {
        case .success(let picture) where isSmall:
          sizes[key] = picture.size
          small.put(picture.image, for: key)
        case .success(let picture): keep(picture, for: key)
        case .failure(let problem):
          // A small one stays, and the large one is asked for when it is looked at again.
          if small[key] == nil { problems[key] = problem }
        }
      }
      isAsking = false
    }
  }

  /// nil when nobody wants it any more: then it is not even unpacked.
  private func load(
    _ key: Key, scale: CGFloat, small: Bool
  ) async -> Result<Picture, PictureProblem>? {
    do {
      let reply = try await hub.send(.image(attachment: key.attachment), in: key.project)
      guard wanted.contains(where: { $0.key == key }) else { return nil }
      if small {
        let side = CGFloat(Self.smallSide)
        return .success(
          try await PictureFile.read(reply, into: CGSize(width: side, height: side), scale: 1))
      }
      return .success(try await PictureFile.read(reply, into: Self.box, scale: scale))
    } catch {
      return .failure(PictureProblem(error))
    }
  }

  private func keep(_ picture: Picture, for key: Key) {
    sizes[key] = picture.size
    small.remove(key)
    if let (old, image) = full.put(picture.image, for: key), views[old] != nil {
      small.put(image.drawn(side: Self.smallSide), for: old)
    }
  }
}

/// Holds so many pictures and no more; the last one used is at the end.
private struct Shelf {
  let most: Int
  var items: [(key: Pictures.Key, image: CGImage)] = []

  init(most: Int) { self.most = most }

  subscript(key: Pictures.Key) -> CGImage? { items.first { $0.key == key }?.image }

  mutating func remove(_ key: Pictures.Key) { items.removeAll { $0.key == key } }

  /// Returns the one that had to go.
  @discardableResult
  mutating func put(_ image: CGImage, for key: Pictures.Key) -> (key: Pictures.Key, image: CGImage)? {
    remove(key)
    items.append((key, image))
    return items.count > most ? items.removeFirst() : nil
  }
}
