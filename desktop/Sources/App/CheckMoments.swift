import AppKit
import DeskCore
import Metal
import QuartzCore
import SwiftUI

/// For `CheckRun`: the window in the middle of a flip or a send, drawn by the app
/// itself off screen. The glass of an arriving card can't be drawn.
final class Moments {
  private let parts: WindowParts
  private let panel: Panel
  private let motion: Motion

  init(_ parts: WindowParts, in panel: Panel) {
    self.parts = parts
    self.panel = panel
    motion = Motion(frame: NSRect(origin: .zero, size: panel.frame.size))
  }

  /// The window so many seconds after `act`, as PNGs in base64 with commas between.
  func draw(_ times: [Double], during act: () async -> Void) async -> String {
    let size = panel.frame.size
    let root = CALayer()
    root.frame = CGRect(origin: .zero, size: size)
    root.isGeometryFlipped = true
    root.addSublayer(motion.canvas)
    motion.canvas.isGeometryFlipped = false
    guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue(),
      let sheet = Self.sheet(size, on: device)
    else { return "none" }
    let renderer = CARenderer(
      mtlTexture: sheet, options: [kCARendererMetalCommandQueue: queue])
    renderer.layer = root
    renderer.bounds = root.bounds

    let stage = parts.board.stage
    let mine = StackStage(parts, motion: motion) { [panel] in panel.scrolled }
    let isCalm = parts.isCalm
    parts.isCalm = { false }
    defer { parts.isCalm = isCalm }
    if let shown = panel.contentView { mine.clock = shown }
    parts.board.stage = mine
    await act()
    // The pictures are there when the turn begins.
    while parts.old != nil, !parts.isMoving { try? await Task.sleep(for: .milliseconds(1)) }
    parts.board.stage = stage
    root.contents = background(size)
    CATransaction.flush()
    let start = CACurrentMediaTime()
    var pictures: [String] = []
    for time in times {
      renderer.beginFrame(atTime: start + time, timeStamp: nil)
      renderer.addUpdate(root.bounds)
      renderer.render()
      renderer.endFrame()
      queue.makeCommandBuffer().map {
        $0.commit()
        $0.waitUntilCompleted()
      }
      pictures.append(Self.png(of: sheet) ?? "none")
    }
    motion.end()
    return pictures.joined(separator: ",")
  }

  /// Everything but the stack, as it is hidden while pictures play.
  private func background(_ size: CGSize) -> CGImage? {
    let room = parts.places[.stack] ?? .zero
    let floor = size.height - room.maxY - Overlay.footHeight - Overlay.footGap
    let overlay = Overlay(desk: parts.board.desk, size: size, floor: floor, left: 0)
    return picture(
      overlay.background { PictureOrder.desktop(height: size.height, bright: false) }
        .environment(parts), scale: 1)
  }

  private static func sheet(_ size: CGSize, on device: any MTLDevice) -> (any MTLTexture)? {
    let kind = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .bgra8Unorm, width: Int(size.width), height: Int(size.height), mipmapped: false)
    kind.usage = [.renderTarget, .shaderRead]
    kind.storageMode = .shared
    return device.makeTexture(descriptor: kind)
  }

  private static func png(of sheet: any MTLTexture) -> String? {
    let (width, height, row) = (sheet.width, sheet.height, sheet.width * 4)
    var pixels = [UInt8](repeating: 0, count: row * height)
    // The graphics card hands it over upside down.
    for y in 0..<height {
      pixels.withUnsafeMutableBytes {
        guard let line = $0.baseAddress?.advanced(by: (height - 1 - y) * row) else { return }
        sheet.getBytes(line, bytesPerRow: row, from: MTLRegionMake2D(0, y, width, 1), mipmapLevel: 0)
      }
    }
    let order = CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
    let image = CGContext(
      data: &pixels, width: width, height: height, bitsPerComponent: 8, bytesPerRow: row,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: order)?.makeImage()
    return image.flatMap {
      NSBitmapImageRep(cgImage: $0).representation(using: .png, properties: [:])
    }?.base64EncodedString()
  }
}
