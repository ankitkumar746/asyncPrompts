import Foundation

/// The longest folder path the project box shows. Change it here; it is not a setting.
public let shortPathLimit = 15

/// The end of a folder path, as whole folder names, in at most `limit`
/// characters: `.../git/proj-A`. A last name that is itself too long is cut
/// and marked: `.../a-big-gran*`.
public func shortPath(_ path: String, limit: Int = shortPathLimit) -> String {
  if path.count <= limit { return path }
  let parts = path.split(separator: "/").map(String.init)
  guard var end = parts.last else { return path }
  if 4 + end.count > limit { return ".../" + end.prefix(limit - 5) + "*" }
  for part in parts.dropLast().reversed() {
    if 4 + part.count + 1 + end.count > limit { break }
    end = part + "/" + end
  }
  return ".../" + end
}

/// The path as another program needs it: the hub writes `~` for the home folder,
/// which is not `NSHomeDirectory()` in the sandbox.
public func fullPath(_ path: String, home: String = realHome) -> String {
  path == "~" || path.hasPrefix("~/") ? home + path.dropFirst() : path
}

public let realHome: String =
  getpwuid(getuid()).flatMap { String(validatingCString: $0.pointee.pw_dir) } ?? NSHomeDirectory()
