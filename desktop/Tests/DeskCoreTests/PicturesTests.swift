import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

@testable import DeskCore

/// A picture file of this size, as ImageIO writes it.
private func file(
  _ type: UTType, _ width: Int, _ height: Int, bits: Int = 8, _ properties: [CFString: Any] = [:]
) throws -> Data {
  let order = bits == 16 ? CGBitmapInfo.byteOrder16Little.rawValue : 0
  let context = try #require(
    CGContext(
      data: nil, width: width, height: height, bitsPerComponent: bits, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue | order))
  let data = NSMutableData()
  let to = try #require(
    CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil))
  CGImageDestinationAddImage(to, try #require(context.makeImage()), properties as CFDictionary)
  try #require(CGImageDestinationFinalize(to))
  return data as Data
}

/// The hub's reply with this file in it.
private func reply(_ file: Data, mime: String = "image/png") -> String {
  #"{"mime":"\#(mime)","base64":"\#(file.base64EncodedString())"}"#
}

private let box = CGSize(width: 756, height: 320)

private func read(_ file: Data, scale: CGFloat = 2) async throws -> Picture {
  try await PictureFile.read(Data(reply(file).utf8), into: box, scale: scale)
}

@Suite struct PictureFileTests {
  private let webp = Data(
    base64Encoded:
      "UklGRhoCAABXRUJQVlA4WAoAAAAgAAAAAwAAAQAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDggLAAAAJABAJ0BKgQAAgACwEwloAJ0ugADmAD+7kMf7mxzi3BX/20P/1of/rQ/6UAA")!

  @Test(arguments: [
    (CGSize(width: 3000, height: 2000), CGSize(width: 480, height: 320)),
    (CGSize(width: 3780, height: 200), CGSize(width: 756, height: 40)),
    (CGSize(width: 100, height: 50), CGSize(width: 100, height: 50)),
    (CGSize(width: 75600, height: 1), CGSize(width: 756, height: 1)),
  ])
  func `a picture fits its place, keeps its shape and is never enlarged`(
    size: CGSize, fitted: CGSize
  ) {
    #expect(PictureFile.fit(size, into: box) == fitted)
  }

  @Test func `the types the hub allows are read`() async throws {
    for type in [UTType.png, .jpeg, .gif] {
      #expect(try await read(file(type, 40, 20)).size == CGSize(width: 40, height: 20))
    }
    #expect(try await read(webp).size == CGSize(width: 4, height: 2))
  }

  @Test(arguments: [UTType.tiff, .bmp, .heic])
  func `other types are refused, whatever the reply calls them`(type: UTType) async throws {
    let file = try file(type, 40, 20)
    await #expect(throws: PictureProblem.unreadable) { try await read(file) }
  }

  /// Not only refused by us: macOS must not even start on them.
  @Test func `once a picture was read, macOS reads no other types in this app`() async throws {
    _ = try await read(file(.png, 40, 20))
    for type in [UTType.tiff, .bmp, .heic] {
      let source = CGImageSourceCreateWithData(try file(type, 40, 20) as CFData, nil)
      #expect(source.flatMap { CGImageSourceCreateImageAtIndex($0, 0, nil) } == nil, "\(type)")
    }
  }

  @Test(arguments: ["", "%PDF-1.4", "<svg xmlns='http://www.w3.org/2000/svg'/>", "\u{89}PNG"])
  func `what is no picture is refused`(text: String) async throws {
    await #expect(throws: PictureProblem.unreadable) { try await read(Data(text.utf8)) }
  }

  @Test(arguments: ["", "{}", #"{"mime":"image/png","base64":7}"#, #"{"mime":"image/png","base64":"?"}"#])
  func `a reply that makes no sense is refused`(reply: String) async throws {
    await #expect(throws: PictureProblem.unreadable) {
      try await PictureFile.read(Data(reply.utf8), into: box, scale: 2)
    }
  }

  @Test func `a picture is made no larger than the screen needs`() async throws {
    let large = try file(.png, 3000, 2000)
    for (scale, width) in [(2.0, 960), (1.0, 480)] {
      let picture = try await read(large, scale: scale)
      #expect(picture.image.width == width)
      #expect(picture.size == CGSize(width: 3000, height: 2000))
    }
    #expect(try await read(file(.png, 100, 50)).image.width == 100)
  }

  @Test func `an enlarged picture has no more pixels than a screen`() async throws {
    let data = Data(reply(try file(.png, 6000, 4000)).utf8)
    let image = try await PictureFile.read(data, most: 6_000_000).image
    #expect((5_900_000...6_010_000).contains(image.width * image.height))
  }

  @Test func `a photo taken sideways stands upright`() async throws {
    let photo = try file(.jpeg, 400, 200, [kCGImagePropertyOrientation: 6])
    let picture = try await read(photo)
    #expect(picture.size == CGSize(width: 200, height: 400))
    #expect(picture.image.height > picture.image.width)
  }

  /// macOS makes a second copy of any other picture it shows, and keeps it.
  @Test(arguments: [8, 16])
  func `a picture has the pixels the screen takes as they are`(bits: Int) async throws {
    let image = try await read(file(.png, 1000, 600, bits: bits)).image
    #expect(image.bitsPerPixel == 32)
    #expect(image.byteOrderInfo == .order32Little)
    #expect(image.alphaInfo == .premultipliedFirst)
    #expect(image.colorSpace == CGDisplayCopyColorSpace(CGMainDisplayID()))
  }

  @Test func `a small file that would unpack to very much is refused`() async throws {
    let small = try file(.gif, 3000, 2900)
    #expect(small.count < 100_000)
    await #expect(throws: PictureProblem.tooLarge) { try await read(small) }
  }

  @Test func `what has to be unpacked whole may have fewer pixels`() {
    #expect(PictureFile.allows(8064, 6048, unpacksWhole: false))
    #expect(!PictureFile.allows(8000, 8000, unpacksWhole: false))
    #expect(PictureFile.allows(3840, 2160, unpacksWhole: true))
    #expect(!PictureFile.allows(4000, 3000, unpacksWhole: true))
    #expect(!PictureFile.allows(.max, .max, unpacksWhole: false))
    #expect(!PictureFile.allows(0, 10, unpacksWhole: false))
  }

  @Test func `a PNG in several passes has to be unpacked whole`() async throws {
    let passes = [kCGImagePropertyPNGDictionary: [kCGImagePropertyPNGInterlaceType: 1]]
    await #expect(throws: PictureProblem.tooLarge) {
      try await read(file(.png, 4000, 3000, passes as [CFString: Any]))
    }
    #expect(try await read(file(.png, 4000, 3000)).image.width == 853)
  }
}

@MainActor @Suite(.timeLimit(.minutes(1))) struct PicturesTests {
  private let hub = FakeHub()
  private let pictures: Pictures

  init() { pictures = Pictures(hub: hub) }

  private func key(_ id: String) -> Pictures.Key { Pictures.Key(project: "shop", attachment: id) }

  private var asked: [String] {
    hub.requests.compactMap { if case .image(let id) = $0.action { id } else { nil } }
  }
  private func until(_ check: () -> Bool) async throws {
    while !check() { try await Task.sleep(for: .milliseconds(2)) }
  }
  private func open(_ ids: String...) {
    for id in ids {
      pictures.appeared(key(id))
      pictures.look(at: key(id), scale: 2)
    }
  }
  /// The hub sends the picture that was asked for last.
  private func send(_ id: String) async throws {
    try await until { asked.last == id }
    hub.reply(reply(try file(.png, 1000, 600)))
    try await until { if case .picture = pictures.shown(key(id)) { true } else { false } }
  }
  /// How wide the picture held is, in pixels.
  private func width(_ id: String) -> Int? {
    if case .picture(let image, _) = pictures.shown(key(id)) { image.width } else { nil }
  }
  private func isLoading(_ id: String) -> Bool {
    if case .loading = pictures.shown(key(id)) { true } else { false }
  }

  @Test func `a picture is asked for in its project, and shown`() async throws {
    open("a")
    #expect(isLoading("a"))
    #expect(hub.requests == [.init(action: .image(attachment: "a"), project: "shop")])
    try await send("a")
    #expect(width("a") == 1000)
  }

  @Test func `enlarged, it is asked for again with all its pixels, and not kept`() async throws {
    async let large = pictures.large(key("a"))
    try await until { asked == ["a"] }
    hub.reply(reply(try file(.png, 3000, 1900)))
    #expect(await large?.width == 3000)
    #expect(pictures.held == 0)
  }

  @Test func `one that can't be had larger stays as it is`() async throws {
    async let large = pictures.large(key("a"))
    try await until { asked == ["a"] }
    hub.reply("{}")
    #expect(await large == nil)
    #expect(isLoading("a"))
  }

  @Test func `however many views show it, it is asked for once`() async throws {
    open("a", "a")
    try await send("a")
    open("a")
    pictures.look(at: key("a"), scale: 2)
    #expect(asked == ["a"])
  }

  @Test func `pictures are asked for one at a time`() async throws {
    open("a", "b")
    #expect(asked == ["a"])
    try await send("a")
    try await send("b")
    #expect(asked == ["a", "b"])
  }

  @Test func `two stay in full size, older ones turn small until they are looked at`() async throws {
    open("a", "b", "c")
    for id in ["a", "b", "c"] { try await send(id) }
    #expect(width("a") == Pictures.smallSide)
    #expect(["b", "c"].map(width) == [1000, 1000])

    pictures.look(at: key("b"), scale: 2)
    pictures.look(at: key("a"), scale: 2)
    #expect(width("a") == Pictures.smallSide)  // shown small until it comes
    try await until { asked.count == 4 }
    hub.reply(reply(try file(.png, 1000, 600)))
    try await until { width("a") == 1000 }
    #expect(width("b") == 1000)
    #expect(width("c") == Pictures.smallSide)
  }

  @Test func `of many pictures only the last ones stay small`() async throws {
    let ids = (0..<Pictures.mostSmall + 4).map { "p\($0)" }
    for id in ids {
      open(id)
      try await send(id)
    }
    #expect(ids.filter { width($0) != nil }.count == Pictures.mostSmall + 2)
    // The place of one that went keeps its shape.
    guard case .loading(let size) = pictures.shown(key("p0")) else { throw Unexpected() }
    #expect(size == CGSize(width: 1000, height: 600))
  }

  @Test func `a view that goes away before its picture comes leaves nothing behind`() async throws {
    open("a", "b", "c")
    pictures.disappeared(key("a"))
    pictures.disappeared(key("b"))
    hub.reply(reply(try file(.png, 1000, 600)))
    try await send("c")
    #expect(asked == ["a", "c"])
    #expect(isLoading("a"))
    #expect(pictures.held == 1)
  }

  @Test func `a picture that left the screen before its turn is not asked for`() async throws {
    open("a", "b", "c")
    pictures.lookAway(from: key("b"))
    try await send("a")
    try await send("c")
    #expect(asked == ["a", "c"])
    pictures.look(at: key("b"), scale: 2)
    try await send("b")
  }

  @Test func `a picture still shown elsewhere stays wanted`() async throws {
    open("a", "a", "b", "b")
    pictures.disappeared(key("a"))
    pictures.lookAway(from: key("b"))
    try await send("a")
    try await send("b")
    #expect(width("a") == 1000)
  }

  @Test func `a picture whose view came back while it was on its way is shown`() async throws {
    open("a")
    pictures.disappeared(key("a"))
    open("a")
    try await send("a")
    #expect(asked == ["a"])
  }

  @Test func `clear lets go of every picture, also of those on their way`() async throws {
    open("a", "b", "c", "d", "e")
    for id in ["a", "b", "c"] { try await send(id) }
    try await until { asked.last == "d" }
    pictures.clear()
    #expect(pictures.held == 0)
    hub.reply(reply(try file(.png, 1000, 600)))
    try await Task.sleep(for: .milliseconds(50))
    #expect(pictures.held == 0)
    #expect(asked == ["a", "b", "c", "d"])

    pictures.look(at: key("a"), scale: 2)
    try await send("a")
    #expect(width("a") == 1000)
  }

  @Test(arguments: [
    ("gone", "asyncPrompts can't be reached, so this picture can't be shown.", true),
    ("rate_limited", "That was a lot at once. Wait a moment and try again.", true),
    ("not_found", "This picture is no longer there.", false),
    ("internal", "This picture couldn't be loaded.", true),
    ("a_later_one", "This picture couldn't be loaded.", true),
  ])
  func `a picture that can't be loaded says why, and can be asked for again`(
    code: String, words: String, canRetry: Bool
  ) async throws {
    open("a", "b")
    hub.refuse(code)
    try await until { !isLoading("a") }
    guard case .failed(let problem) = pictures.shown(key("a")) else { throw Unexpected() }
    #expect(problem.words == words)
    #expect(problem.canRetry == canRetry)
    // Not by itself: that could go on for ever. And the next one has its turn.
    pictures.look(at: key("a"), scale: 2)
    #expect(asked == ["a", "b"])
    try await send("b")

    pictures.retry(key("a"), scale: 2)
    try await send("a")
    #expect(width("a") == 1000)
  }

  @Test func `a small picture stays when the large one can't be loaded, until it is looked at again`()
    async throws
  {
    open("a", "b", "c")
    for id in ["a", "b", "c"] { try await send(id) }
    for times in 1...2 {
      pictures.look(at: key("a"), scale: 2)
      try await until { asked.count == 3 + times }
      hub.refuse("gone")
      // Never by itself: that could go on for ever.
      try await Task.sleep(for: .milliseconds(50))
      #expect(asked.count == 3 + times)
      #expect(width("a") == Pictures.smallSide)
    }
    pictures.look(at: key("a"), scale: 2)
    try await until { asked.count == 6 }
    hub.reply(reply(try file(.png, 1000, 600)))
    try await until { width("a") == 1000 }
  }

  @Test func `a failure is forgotten when its view goes`() async throws {
    open("a")
    hub.refuse("gone")
    try await until { !isLoading("a") }
    pictures.disappeared(key("a"))
    open("a")
    #expect(asked == ["a", "a"])
    hub.refuse("gone")
  }
}
