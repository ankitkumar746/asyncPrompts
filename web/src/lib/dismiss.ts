/**
 * Whether the current press (pointer down) closed something, such as a menu
 * closing on a click outside it. A click that only dismisses must not also
 * act on what lies under it (fold a card).
 */
let dismissed = false;

// Registered when this module loads, so it runs before any menu's own
// outside-press listener, which is added when the menu opens.
if (typeof document !== 'undefined') {
  document.addEventListener(
    'pointerdown',
    () => {
      dismissed = false;
    },
    true,
  );
}

export function markPressDismissed(): void {
  dismissed = true;
}

export function pressDismissedSomething(): boolean {
  return dismissed;
}
