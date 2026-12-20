import Foundation

/// The address the hub gave for its web page, if it is one on this Mac. The
/// browser gets nothing else: whoever answers on the socket could name any.
public func localPage(_ address: String) -> URL? {
  guard let url = URL(string: address), url.scheme?.lowercased() == "http",
    url.user() == nil, url.password() == nil,
    let host = url.host(percentEncoded: false)?.lowercased(),
    host == "127.0.0.1" || host == "localhost"
  else { return nil }
  return url
}

/// Whether this socket is in a temporary folder, as only a test's hub is. The
/// app takes orders from a script for such a hub alone, never for yours.
public func isTemporary(socket: String) -> Bool {
  guard !(socket as NSString).pathComponents.contains("..") else { return false }
  return ["/private/var/folders/", "/private/tmp/"].contains { socket.hasPrefix($0) }
}
