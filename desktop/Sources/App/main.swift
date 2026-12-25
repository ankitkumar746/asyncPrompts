import AppKit
import DeskCore

/// Written by the build (scripts/desktop.ts).
let socketPath = Bundle.main.object(forInfoDictionaryKey: "AsyncPromptsSocket") as? String

if CommandLine.arguments.dropFirst().first == "--self-test" {
  exit(selfTest(Array(CommandLine.arguments.dropFirst(2)), socket: socketPath) ? 0 : 1)
}

if CommandLine.arguments.dropFirst().first == "--forget-login" {
  do { try LoginSwitch(MacLoginItems()).forget() } catch {
    print(error.localizedDescription)
    exit(1)
  }
  exit(0)
}

let isChecking = CommandLine.arguments.contains("--check")
if isChecking, !isTemporary(socket: socketPath ?? "") {
  print("--check is only for an app built for a hub in a temporary folder")
  exit(1)
}

let app = NSApplication.shared
let delegate = AppDelegate(isChecking: isChecking)
app.setActivationPolicy(.accessory)
app.delegate = delegate
app.run()
