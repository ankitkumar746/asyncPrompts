// swift-tools-version: 6.2
import PackageDescription

// `DeskCore` has no windows and is fully tested; `App` draws. Builds with
// Apple's command line tools alone: no Xcode, no dependencies.
let package = Package(
  name: "desktop",
  platforms: [.macOS(.v26)],
  targets: [
    .target(name: "DeskCore"),
    .executableTarget(
      name: "App", dependencies: ["DeskCore"],
      swiftSettings: [.defaultIsolation(MainActor.self)]),
    .testTarget(name: "DeskCoreTests", dependencies: ["DeskCore"]),
  ]
)
