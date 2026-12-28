import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Why a pasted picture was not added, in words for the human.
enum PictureNotAdded: Error, Equatable {
  case unreadable, tooLarge

  var words: String {
    switch self {
    case .unreadable: "That picture can’t be read. Try a screenshot, or a PNG or JPEG."
    case .tooLarge: "That picture is over 5 MB. Try a smaller part of the screen."
    }
  }
}

/// A picture you pasted, as it came. The limits are those of the web page
/// (web/src/lib/pictures.ts).
public enum PastedPicture: Equatable, Sendable {
  case file(URL)
  case data(Data)

  /// The longer side of the largest picture Claude looks at.
  static let mostSide: CGFloat = 2576
  /// Sent as it is up to here; a larger one is packed smaller first.
  static let mostKept = 2 * 1024 * 1024
  /// The hub's limit.
  private static let most = 5 * 1024 * 1024
  /// No file above this is even read.
  private static let mostRead = 100 * 1024 * 1024

  /// The pictures in a paste, or none when it is text. A spreadsheet puts a picture
  /// of the cells beside their text: that is text. A file copied in Finder has only
  /// its name as text: that is a picture.
  public static func found(text: String?, files: [URL], image: () -> Data?) -> [PastedPicture] {
    if !files.isEmpty {
      return files.filter { UTType(filenameExtension: $0.pathExtension)?.conforms(to: .image) == true }
        .map(PastedPicture.file)
    }
    guard text?.allSatisfy(\.isWhitespace) != false else { return [] }
    return image().map { [.data($0)] } ?? []
  }

  /// The picture as it is sent: untouched if it can be, else smaller.
  @concurrent func packed() async throws -> (name: String, file: Data) {
    do {
      let file = try await Self.pack(read())
      if case .file(let url) = self { return (url.lastPathComponent, file) }
      return (PictureFile.type(of: file) == .jpeg ? "image.jpg" : "image.png", file)
    } catch let problem as PictureProblem {
      throw problem == .tooLarge ? PictureNotAdded.tooLarge : .unreadable
    }
  }

  private func read() throws -> Data {
    switch self {
    case .data(let data):
      guard data.count <= Self.mostRead else { throw PictureNotAdded.tooLarge }
      return data
    case .file(let url):
      guard let about = try? url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey]),
        about.isRegularFile == true
      else { throw PictureNotAdded.unreadable }
      guard about.fileSize ?? 0 <= Self.mostRead else { throw PictureNotAdded.tooLarge }
      guard let file = try? Data(contentsOf: url) else { throw PictureNotAdded.unreadable }
      return file
    }
  }

  private static func pack(_ pasted: Data) async throws -> Data {
    let file = PictureFile.type(of: pasted) == nil ? try await converted(pasted) : pasted
    let (source, size, type) = try PictureFile.open(file)
    let side = max(size.width, size.height)
    if file.count <= mostKept, side <= mostSide { return file }
    let image = try PictureFile.unpack(source, side: min(side, mostSide))
    // Screenshots stay sharp as PNG; photos only get small as JPEG.
    if type != .jpeg, let png = write(image, as: .png), png.count <= mostKept { return png }
    guard let jpeg = jpeg(image) else { throw PictureNotAdded.unreadable }
    guard jpeg.count <= most else { throw PictureNotAdded.tooLarge }
    return jpeg
  }

  /// On white: JPEG has no see-through dots, and they would turn black.
  static func jpeg(_ image: CGImage) -> Data? {
    let all = CGRect(x: 0, y: 0, width: image.width, height: image.height)
    let context = CGContext(
      data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    context?.setFillColor(gray: 1, alpha: 1)
    context?.fill(all)
    context?.draw(image, in: all)
    return context?.makeImage().flatMap { write($0, as: .jpeg) }
  }

  private static func write(_ image: CGImage, as type: UTType) -> Data? {
    let data = NSMutableData()
    guard
      let to = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil)
    else { return nil }
    let quality = [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary
    CGImageDestinationAddImage(to, image, quality)
    return CGImageDestinationFinalize(to) ? data as Data : nil
  }

  // MARK: other types

  /// This app reads no other types (`PictureFile`), and must not start to for a paste:
  /// macOS' own `sips` turns them into one it reads, in a process of its own, which
  /// macOS holds to what this app may do. Many apps copy a picture as TIFF, and an
  /// iPhone's photos are HEIC; it gets no other types, though it knows many.
  private static func converted(_ file: Data) async throws -> Data {
    let folder = FileManager.default.temporaryDirectory
      .appending(path: "asyncprompts-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: folder) }
    let (from, to) = (folder.appending(path: "from"), folder.appending(path: "to"))
    let isTIFF = file.starts(with: [0x49, 0x49, 0x2A, 0]) || file.starts(with: [0x4D, 0x4D, 0, 0x2A])
    let brand = String(decoding: file.dropFirst(4).prefix(8), as: UTF8.self)
    let isHEIC = ["ftypheic", "ftypheix", "ftypmif1", "ftypmsf1"].contains(brand)
    guard isTIFF || isHEIC || file.starts(with: Data("BM".utf8)) else {
      throw PictureNotAdded.unreadable
    }
    do {
      try FileManager.default.createDirectory(
        at: folder, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
      try file.write(to: from)
      // Its size first, which is in the header: unpacked it may take gigabytes.
      let about = try await sips(["-g", "pixelWidth", "-g", "pixelHeight", from.path])
      let width = about.firstMatch(of: /pixelWidth: (\d+)/).flatMap { Int($0.1) }
      let height = about.firstMatch(of: /pixelHeight: (\d+)/).flatMap { Int($0.1) }
      guard let width, let height else { throw PictureNotAdded.unreadable }
      guard PictureFile.allows(width, height, unpacksWhole: false) else {
        throw PictureNotAdded.tooLarge
      }
      // A screenshot may be a TIFF, and is sharper as PNG; the rest are mostly photos.
      _ = try await sips(["-s", "format", isTIFF ? "png" : "jpeg", from.path, "--out", to.path])
      return try PastedPicture.file(to).read()
    } catch let problem as PictureNotAdded {
      throw problem
    } catch {
      throw PictureNotAdded.unreadable
    }
  }

  /// What it printed, once it has ended.
  private static func sips(_ arguments: [String]) async throws -> String {
    let (process, printed) = (Process(), Pipe())
    process.executableURL = URL(filePath: "/usr/bin/sips")
    process.arguments = arguments
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = printed
    process.standardError = FileHandle.nullDevice
    let (ended, end) = AsyncStream<Void>.makeStream()
    process.terminationHandler = { _ in end.finish() }
    try process.run()
    let pid = process.processIdentifier
    // A damaged file must not keep it busy for ever.
    let late = Task {
      try await Task.sleep(for: .seconds(20))
      kill(pid, SIGKILL)
    }
    for await _ in ended {}
    late.cancel()
    return String(decoding: printed.fileHandleForReading.availableData, as: UTF8.self)
  }
}
