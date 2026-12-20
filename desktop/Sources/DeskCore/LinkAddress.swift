import Foundation

/// Where a link in a card really leads; its words can say something else. There
/// is none for a link that must not be opened: only web pages can be, and only
/// plain ones.
public struct LinkAddress: Equatable, Sendable {
  public let url: URL
  /// `before`, `host` and `after` together are the whole address.
  public let before: String
  public let host: String
  public let after: String

  public init?(_ url: URL) {
    guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
      // `https://apple.com@evil.com` leads to evil.com.
      url.user() == nil, url.password() == nil,
      let host = url.host(percentEncoded: false), !host.isEmpty,
      host.unicodeScalars.allSatisfy(Self.isPlain)
    else { return nil }
    let address = url.absoluteString
    guard let start = address.range(of: "://")?.upperBound else { return nil }
    var end = address[start...].firstIndex { "/?#".contains($0) } ?? address.endIndex
    if let port = address[start..<end].lastIndex(of: ":"),
      address[port..<end].dropFirst().allSatisfy(\.isNumber)  // not inside `[::1]`
    {
      end = port
    }
    self.url = url
    before = String(address[..<start])
    self.host = String(address[start..<end])
    after = String(address[end...])
  }

  /// Not blank or invisible, and not turning the direction of the text (`.format` has those too).
  private static func isPlain(_ sign: Unicode.Scalar) -> Bool {
    let properties = sign.properties
    return !properties.isWhitespace && properties.generalCategory != .control
      && properties.generalCategory != .format
  }
}
