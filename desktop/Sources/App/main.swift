import AppKit

/// Written by the build (scripts/desktop.ts).
let socketPath = Bundle.main.object(forInfoDictionaryKey: "AsyncPromptsSocket") as? String

if CommandLine.arguments.dropFirst().first == "--self-test" {
  exit(selfTest(Array(CommandLine.arguments.dropFirst(2)), socket: socketPath) ? 0 : 1)
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.setActivationPolicy(.accessory)
app.delegate = delegate
app.run()
