import Carbon.HIToolbox
import os

/// Control+Option+Space, from any app. Carbon's call is old, but it is the one
/// that needs no Accessibility permission. When it is not available the app
/// says so in the log, and is opened with a click on the tab.
final class HotKey {
  private let onPress: () -> Void
  private var key: EventHotKeyRef?

  /// `claim`: take the keys from the whole Mac. Off in the app's own check,
  /// which must not take them from the person at it.
  init(claim: Bool, onPress: @escaping () -> Void) {
    self.onPress = onPress
    var pressed = EventTypeSpec(
      eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    let installed = InstallEventHandler(
      GetApplicationEventTarget(),
      { _, _, me in
        guard let me else { return OSStatus(eventNotHandledErr) }
        let hotKey = Unmanaged<HotKey>.fromOpaque(me).takeUnretainedValue()
        // macOS calls this on the main thread, where the app's events arrive.
        MainActor.assumeIsolated { hotKey.onPress() }
        return noErr
      }, 1, &pressed, Unmanaged.passUnretained(self).toOpaque(), nil)
    guard installed == noErr else {
      Self.log.error("the shortcut is not available: no handler (\(installed))")
      return
    }
    guard claim else { return }
    let registered = RegisterEventHotKey(
      UInt32(kVK_Space), UInt32(controlKey | optionKey), EventHotKeyID(signature: 0x6170, id: 1),
      GetApplicationEventTarget(), 0, &key)
    if registered != noErr {
      Self.log.error("Control+Option+Space is not available (\(registered))")
    }
  }

  /// What macOS sends when the keys are pressed, sent by the app to itself.
  static func pretend() -> Bool {
    var event: EventRef?
    let made = CreateEvent(
      nil, OSType(kEventClassKeyboard), UInt32(kEventHotKeyPressed), 0, 0, &event)
    defer { ReleaseEvent(event) }
    return made == noErr && SendEventToEventTarget(event, GetApplicationEventTarget()) == noErr
  }

  private static let log = Logger(
    subsystem: "io.github.ankitkumar746.asyncprompts", category: "shortcut")
}
