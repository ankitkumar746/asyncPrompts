import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

@testable import DeskCore

private func size(of file: Data) throws -> CGSize {
  let source = try #require(CGImageSourceCreateWithData(file as CFData, nil))
  let about = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
  return CGSize(
    width: try #require(about?[kCGImagePropertyPixelWidth] as? Int),
    height: try #require(about?[kCGImagePropertyPixelHeight] as? Int))
}

private let png: [UInt8] = [0x89, 0x50, 0x4E, 0x47]
private let jpeg: [UInt8] = [0xFF, 0xD8, 0xFF]

/// Every pixel another colour, so that a PNG of it is large.
private func noise(_ type: UTType, _ width: Int, _ height: Int, alpha: UInt8 = 255) throws -> Data {
  var random = SystemRandomNumberGenerator()
  var pixels = Data(count: width * height * 4)
  pixels.withUnsafeMutableBytes { bytes in
    for start in stride(from: 0, to: bytes.count, by: 4) {
      bytes.storeBytes(of: random.next(), toByteOffset: start, as: UInt32.self)
      bytes[start + 3] = alpha
      if alpha == 0 { (bytes[start], bytes[start + 1], bytes[start + 2]) = (0, 0, 0) }
    }
  }
  let provider = try #require(CGDataProvider(data: pixels as CFData))
  let image = try #require(
    CGImage(
      width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
      space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
      provider: provider, decode: nil,
      shouldInterpolate: false, intent: .defaultIntent))
  let data = NSMutableData()
  let to = try #require(CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil))
  CGImageDestinationAddImage(to, image, nil)
  try #require(CGImageDestinationFinalize(to))
  return data as Data
}

/// What a paste holds, and how a picture in it is made ready for Claude.
@Suite(.timeLimit(.minutes(1))) struct PastedPictureTests {
  private let shot = URL(filePath: "/x/Shot 1.png")

  @Test func `a picture without words is a picture`() {
    let data = Data([1])
    #expect(PastedPicture.found(text: nil, files: [], image: { data }) == [.data(data)])
    #expect(PastedPicture.found(text: " \n", files: [], image: { data }) == [.data(data)])
    #expect(PastedPicture.found(text: nil, files: [], image: { nil }).isEmpty)
  }

  @Test func `cells of a spreadsheet are text, though a picture of them comes along`() {
    #expect(PastedPicture.found(text: "Mon 12", files: [], image: { Data([1]) }).isEmpty)
  }

  @Test func `files copied in Finder are pictures, though their names come along as text`() {
    let photo = URL(filePath: "/x/me.HEIC")
    let found = PastedPicture.found(
      text: "Shot 1.png\rme.HEIC\rnotes.txt",
      files: [shot, photo, URL(filePath: "/x/notes.txt")], image: { Data([1]) })
    #expect(found == [.file(shot), .file(photo)])
  }

  @Test func `of another file there is only its icon, which is no picture`() {
    let notes = URL(filePath: "/x/notes.txt")
    #expect(PastedPicture.found(text: "notes.txt", files: [notes], image: { Data([1]) }).isEmpty)
    #expect(PastedPicture.found(text: nil, files: [notes], image: { Data([1]) }).isEmpty)
  }

  @Test(arguments: [UTType.png, .jpeg, .gif])
  func `one Claude can read is sent as it is`(type: UTType) async throws {
    let picture = try file(type, 2576, 40)
    #expect(try await PastedPicture.data(picture).packed().file == picture)
  }

  @Test func `one with more pixels than Claude looks at is made smaller, and stays sharp`()
    async throws
  {
    let packed = try await PastedPicture.data(file(.png, 5152, 1000)).packed().file
    #expect(try size(of: packed) == CGSize(width: 2576, height: 500))
    #expect(packed.starts(with: png))
  }

  @Test func `a photo stays a JPEG when it is made smaller`() async throws {
    let packed = try await PastedPicture.data(file(.jpeg, 5152, 1000)).packed().file
    #expect(try size(of: packed) == CGSize(width: 2576, height: 500))
    #expect(packed.starts(with: jpeg))
  }

  @Test func `one that is large as a PNG becomes a JPEG`() async throws {
    let picture = try noise(.png, 900, 900)
    #expect(picture.count > PastedPicture.mostKept)
    let packed = try await PastedPicture.data(picture).packed().file
    #expect(packed.starts(with: jpeg))
    #expect(try size(of: packed) == CGSize(width: 900, height: 900))
  }

  @Test func `see-through parts turn white in a JPEG, not black`() throws {
    let clear = try noise(.png, 8, 8, alpha: 0)
    let source = try #require(CGImageSourceCreateWithData(clear as CFData, nil))
    let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
    let white = try #require(PastedPicture.jpeg(image))
    let back = try #require(
      CGImageSourceCreateWithData(white as CFData, nil).flatMap {
        CGImageSourceCreateImageAtIndex($0, 0, nil)
      })
    let bytes = try #require(back.dataProvider?.data as Data?)
    #expect(bytes.first == 255)
  }

  /// The app itself must not read these (`PictureFile`), and many apps copy a TIFF.
  @Test(arguments: [UTType.tiff, .heic, .bmp])
  func `other types are turned into one Claude can read`(type: UTType) async throws {
    let packed = try await PastedPicture.data(file(type, 64, 32)).packed().file
    #expect(try size(of: packed) == CGSize(width: 64, height: 32))
    #expect(packed.starts(with: type == .tiff ? png : jpeg))
  }

  @Test(arguments: ["", "%PDF-1.4", "not a picture", "II*\u{0}junk", "%!PS-Adobe-3.0", "8BPS"])
  func `what is no picture is refused`(text: String) async {
    await #expect(throws: PictureNotAdded.unreadable) {
      try await PastedPicture.data(Data(text.utf8)).packed()
    }
  }

  /// Told by its header, before anything unpacks it.
  @Test func `one with far too many dots is refused before it is turned into another type`()
    async throws
  {
    // 10,000 by 6,000 dots, one bit each: 7.5 MB here, 240 MB unpacked.
    var file = Data("BM".utf8)
    func add(_ value: UInt32) { withUnsafeBytes(of: value.littleEndian) { file.append(contentsOf: $0) } }
    for value: UInt32 in [62 + 1252 * 6000, 0, 62, 40, 10_000, 6000, 1 << 16 | 1, 0, 0, 0, 0, 2, 0, 0, 0xFFFFFF] {
      add(value)
    }
    file.append(Data(count: 1252 * 6000))
    await #expect(throws: PictureNotAdded.tooLarge) {
      try await PastedPicture.data(file).packed()
    }
    await #expect(throws: PictureNotAdded.tooLarge) {
      try await PastedPicture.data(Data(count: 101 * 1024 * 1024)).packed()
    }
  }

  @Test func `a file is read, and keeps its name`() async throws {
    let folder = try TempFolder()
    let url = URL(filePath: folder.path).appending(path: "Page 1.png")
    try file(.png, 40, 20).write(to: url)
    #expect(try await PastedPicture.file(url).packed().name == "Page 1.png")
    #expect(try await PastedPicture.data(file(.png, 40, 20)).packed().name == "image.png")
    await #expect(throws: PictureNotAdded.unreadable) {
      try await PastedPicture.file(url.appending(path: "gone.png")).packed()
    }
  }
}

/// Pictures beside an answer or a message that is not sent yet.
@MainActor @Suite(.timeLimit(.minutes(1))) struct PastingTests {
  let test: TestDesk
  private var desk: Desk { test.desk }
  private var hub: ScriptedHub { test.hub }
  private let shot: PastedPicture

  init() throws {
    test = try TestDesk()
    shot = .data(try file(.png, 40, 20))
    test.desk.current = TestDesk.project
    var count = 0
    test.hub.answer = {
      guard case .addImage(let name, _) = $0 else { return "{}" }
      count += 1
      return #"{"attachment":{"id":"p\#(count)","name":"\#(name)","mime":"image/png","size":9}}"#
    }
  }

  private func load(_ items: Item...) { TestDesk.events(items).forEach(desk.apply) }
  private func ids(on id: String) -> [String] { desk[draft: id].pictures.map(\.id) }
  private var removed: [String] {
    hub.asked.compactMap { if case .removeImage(let id) = $0 { id } else { nil } }
  }

  @Test func `a pasted picture goes to the hub, and the draft keeps its id`() async throws {
    load(try TestDesk.fresh("a"))
    hub.whileAsked = { [desk] in #expect(desk.adding(to: "a") > 0) }
    await desk.paste([shot, shot], on: "a")
    #expect(ids(on: "a") == ["p1", "p2"])
    #expect(desk.adding(to: "a") == 0)
    #expect(desk.errors.isEmpty)
  }

  @Test func `nothing is sent while a picture is still on its way`() async throws {
    load(try TestDesk.fresh("a"))
    desk[draft: "a"].text = "Here"
    let board = Board(desk, hub: hub) { _ in false }
    let item = try #require(desk.needs.first)
    #expect(board.canSend(item))
    hub.whileAsked = { #expect(!board.canSend(item)) }
    await desk.paste([shot], on: "a")
    #expect(board.canSend(item))
  }

  @Test func `six fit in one answer, and the rest are left out with a word about it`() async throws {
    load(try TestDesk.fresh("a"))
    await desk.paste([shot, shot], on: "a")
    await desk.paste(Array(repeating: shot, count: 5), on: "a")
    #expect(ids(on: "a").count == 6)
    #expect(
      desk.errors["a"] == "One message can have up to 6 pictures. The rest were left out.")
    desk.removePicture("p1", from: "a")
    #expect(ids(on: "a").count == 5)
    #expect(desk.errors.isEmpty)
  }

  @Test func `one that can't be read says so, and the others are added`() async throws {
    load(try TestDesk.fresh("a"))
    await desk.paste([shot, .data(Data("no".utf8)), shot], on: "a")
    #expect(ids(on: "a").count == 2)
    #expect(desk.errors["a"] == PictureNotAdded.unreadable.words)
  }

  @Test(arguments: [
    ("gone", "x", "Could not reach asyncPrompts, so the picture was not added. Paste it again."),
    ("invalid", "Unknown action.", TabStatus(hub: .hubTooOld).note),
    (
      "invalid", "This project already holds 200 MB of pictures. Clear its resolved cards.",
      "This project already holds 200 MB of pictures. Clear its resolved cards."
    ),
    ("rate_limited", "x", "That was a lot at once. Wait a moment and try again."),
  ])
  func `a picture the hub did not take says why`(code: String, raw: String, words: String?)
    async throws
  {
    load(try TestDesk.fresh("a"))
    hub.answer = { _ in throw HubError(code: code, message: raw) }
    await desk.paste([shot], on: "a")
    #expect(desk.errors["a"] == words)
    #expect(ids(on: "a").isEmpty)
    #expect(desk.adding(to: "a") == 0)
  }

  @Test func `the hub is told of one you take out`() async throws {
    load(try TestDesk.fresh("a"))
    await desk.paste([shot, shot], on: "a")
    desk.removePicture("p1", from: "a")
    #expect(ids(on: "a") == ["p2"])
    while removed.isEmpty { try await Task.sleep(for: .milliseconds(1)) }
    #expect(removed == ["p1"])
  }

  @Test func `one the hub no longer has leaves the answer, and that is said`() async throws {
    load(try TestDesk.fresh("a"))
    await desk.paste([shot], on: "a")
    desk.lostPicture("p1", from: "a")
    #expect(ids(on: "a").isEmpty)
    #expect(desk.errors["a"] == "A picture you pasted is no longer saved. Paste it again.")
    // One that was sent is not in the answer any more: nothing to say.
    desk.removePicture("p1", from: "a")
    desk.lostPicture("p1", from: "a")
    #expect(desk.errors.isEmpty)
  }

  @Test func `pictures of an answer that can't be sent any more are given back`() async throws {
    load(try TestDesk.fresh("a"))
    await desk.paste([shot], on: "a")
    desk.apply(
      .card(project: TestDesk.project, try TestDesk.fresh("a") { $0.status = .resolved; $0.version += 1 }))
    while removed.isEmpty { try await Task.sleep(for: .milliseconds(1)) }
    #expect(removed == ["p1"])
  }

  @Test func `so is one that comes when its card is already closed`() async throws {
    load(try TestDesk.fresh("a"))
    let closed = try TestDesk.fresh("a") { $0.status = .resolved; $0.version += 1 }
    hub.whileAsked = { [desk] in desk.apply(.card(project: TestDesk.project, closed)) }
    await desk.paste([shot], on: "a")
    while removed.isEmpty { try await Task.sleep(for: .milliseconds(1)) }
    #expect(removed == ["p1"])
    #expect(desk.drafts[TestDesk.project, "a"].isEmpty)
  }

  @Test func `a message can be a picture alone`() async throws {
    desk.apply(
      .projects([
        TestDesk.summary(TestDesk.project) {
          $0.sessions = [
            LiveSession(
              id: "s", startedAt: 1, lastActiveAt: 2, delivery: .channelLive, activity: .idle)
          ]
        }
      ]))
    #expect(!desk.canSendMessage)
    await desk.paste([shot], on: Desk.messageField)
    #expect(desk.messagePictures.map(\.id) == ["p1"])
    #expect(desk.canSendMessage)
    await desk.sendMessage()
    guard case .prompt("", ["p1"], "s", _) = hub.asked.last else { throw Unexpected() }
    #expect(desk.messagePictures.isEmpty)
  }

  @Test func `a picture stays with the project it was pasted in`() async throws {
    hub.whileAsked = { [desk] in desk.current = "blog" }
    await desk.paste([shot], on: Desk.messageField)
    #expect(desk.messagePictures.isEmpty)
    #expect(hub.projects == [TestDesk.project])
    desk.current = TestDesk.project
    #expect(desk.messagePictures.map(\.id) == ["p1"])
  }

  @Test func `small ones are asked for small, and don't push the large ones out`() async throws {
    let pictures = Pictures(hub: hub)
    let data = try file(.png, 1200, 900).base64EncodedString()
    hub.answer = { _ in #"{"mime":"image/png","base64":"\#(data)"}"# }
    let keys = (1...4).map { Pictures.Key(project: "shop", attachment: "p\($0)") }
    pictures.appeared(keys[0])
    pictures.look(at: keys[0], scale: 2)
    for key in keys.dropFirst() {
      pictures.appeared(key)
      pictures.look(at: key, scale: 2, small: true)
      pictures.look(at: key, scale: 2, small: true)
    }
    func width(_ key: Pictures.Key) -> Int? {
      if case .picture(let image, _) = pictures.shown(key) { image.width } else { nil }
    }
    while width(keys[3]) == nil { try await Task.sleep(for: .milliseconds(2)) }
    #expect(keys.map(width) == [853, 360, 360, 360])
    #expect(hub.asked.count == 4)
  }
}
