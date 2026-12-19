import Carbon.HIToolbox
import Foundation

/// Control+Option+Space, from any app. Carbon's call is old, but it is the one
/// that needs no Accessibility permission.
final class HotKey {
  private let onPress: () -> Void
  private var key: EventHotKeyRef?

  init(onPress: @escaping () -> Void) {
    self.onPress = onPress
    var pressed = EventTypeSpec(
      eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    InstallEventHandler(
      GetApplicationEventTarget(),
      { _, _, me in
        guard let me else { return OSStatus(eventNotHandledErr) }
        let hotKey = Unmanaged<HotKey>.fromOpaque(me).takeUnretainedValue()
        // macOS calls this on the main thread, where the app's events arrive.
        MainActor.assumeIsolated { hotKey.onPress() }
        return noErr
      }, 1, &pressed, Unmanaged.passUnretained(self).toOpaque(), nil)
    let result = RegisterEventHotKey(
      UInt32(kVK_Space), UInt32(controlKey | optionKey), EventHotKeyID(signature: 0x6170, id: 1),
      GetApplicationEventTarget(), 0, &key)
    if result != noErr { NSLog("Control+Option+Space is not available (%d)", result) }
  }
}
