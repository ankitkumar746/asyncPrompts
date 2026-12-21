import Darwin
import Foundation
import Testing

@testable import DeskCore

@Suite struct LineBufferTests {
  private func add(_ text: String, to lines: inout LineBuffer) throws -> [String] {
    try add(Data(text.utf8), to: &lines).map { String(decoding: $0, as: UTF8.self) }
  }
  private func add(_ data: Data, to lines: inout LineBuffer) throws -> [Data] {
    try data.withUnsafeBytes { try lines.add($0) }
  }

  @Test func `lines come out whole however they were cut`() throws {
    var lines = LineBuffer(limit: 100)
    #expect(try add("one\ntw", to: &lines) == ["one"])
    #expect(try add("", to: &lines) == [])
    #expect(try add("o", to: &lines) == [])
    #expect(try add("\n\nthree\nfour\nfi", to: &lines) == ["two", "three", "four"])
    #expect(try add("ve\n", to: &lines) == ["five"])
  }

  @Test func `a character cut in two survives`() throws {
    var lines = LineBuffer(limit: 100)
    let bytes = Data("é\n".utf8)
    #expect(try add(bytes.prefix(1), to: &lines) == [])
    #expect(try add(bytes.dropFirst(), to: &lines) == [Data("é".utf8)])
  }

  @Test func `a line at the limit is read and a longer one refused, ended or not`() throws {
    var lines = LineBuffer(limit: 5)
    #expect(try add("12345\n", to: &lines) == ["12345"])
    #expect(try add("123", to: &lines) == [])
    #expect(throws: LineBuffer.TooLong.self) { try add("456\n", to: &lines) }
    lines = LineBuffer(limit: 5)
    #expect(throws: LineBuffer.TooLong.self) { try add("123456", to: &lines) }
  }

  @Test func `a long line keeps every byte, and the next one starts afresh`() throws {
    var lines = LineBuffer(limit: 1_000_000)
    let long = Data((0..<900_000).map { UInt8($0 % 251) }.map { $0 == 0x0a ? 0x0b : $0 })
    var found: [Data] = []
    var rest = long + Data("\nshort\n".utf8)
    while !rest.isEmpty {
      found += try add(rest.prefix(65_536), to: &lines)
      rest = rest.dropFirst(65_536)
    }
    #expect(found == [long, Data("short".utf8)])
    #expect(try add(long, to: &lines).isEmpty)
    #expect(throws: LineBuffer.TooLong.self) { try add(long, to: &lines) }
  }

  @Test func `a long line does not lie in the app's usual memory, a short one does`() throws {
    var lines = LineBuffer(limit: 1_000_000)
    let found = try add(Data(count: 900_000) + Data("\n".utf8), to: &lines)
      + add(Data(count: 9_000) + Data("\n".utf8), to: &lines)
    // The size macOS knows of a block from there; 0 for any other.
    let usual = found.map { $0.withUnsafeBytes { malloc_size($0.baseAddress) } }
    #expect(usual.map { $0 > 0 } == [false, true])
  }

  /// From 256 KB on, a line is kept in memory of its own.
  @Test(arguments: [256 * 1024, 256 * 1024 + 1, 600_000])
  func `a line comes out whole at the sizes where its memory changes`(size: Int) throws {
    var lines = LineBuffer(limit: 600_000)
    let line = Data((0..<size).map { UInt8(0x20 + $0 % 90) })
    #expect(try add(line.prefix(200_000), to: &lines).isEmpty)
    #expect(try add(line.dropFirst(200_000), to: &lines).isEmpty)
    #expect(try add(Data("\n".utf8), to: &lines) == [line])
    #expect(try add("next\n", to: &lines) == ["next"])
  }

  @Test func `a long line keeps its start when macOS has no memory of its own for it`() throws {
    var lines = LineBuffer(limit: .max)  // more than macOS gives
    let line = Data((0..<400_000).map { UInt8(0x20 + $0 % 90) })
    #expect(try add(line.prefix(200_000), to: &lines).isEmpty)
    #expect(try add(line.dropFirst(200_000) + Data("\n".utf8), to: &lines) == [line])
  }

  /// Looking through the whole buffer again for every chunk would be 16 GB of work.
  @Test(.timeLimit(.minutes(1)))
  func `the longest line in small pieces takes no time to speak of`() throws {
    var lines = LineBuffer(limit: maxLineBytes)
    let piece = Data(repeating: 0x61, count: 2048)
    for _ in 0..<(maxLineBytes / piece.count) { #expect(try add(piece, to: &lines).isEmpty) }
    #expect(try add(Data("\n".utf8), to: &lines).map(\.count) == [maxLineBytes])
  }
}
