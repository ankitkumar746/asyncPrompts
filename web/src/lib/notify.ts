import { useCallback, useState } from 'react';

const KEY = 'asyncPrompts.notify';
const supported = () => typeof window !== 'undefined' && 'Notification' in window;
const wanted = () => localStorage.getItem(KEY) === '1';

/** True when the human opted in and the browser still allows it. */
export const notificationsOn = (): boolean =>
  supported() && wanted() && Notification.permission === 'granted';

/**
 * Opt-in desktop notifications. Permission is only ever requested from the
 * toggle's click handler (a user gesture), never on load.
 */
export function useNotifications() {
  const [enabled, setEnabled] = useState(notificationsOn);
  const toggle = useCallback(async () => {
    if (!supported()) return;
    if (enabled) {
      localStorage.setItem(KEY, '0');
      setEnabled(false);
      return;
    }
    const permission =
      Notification.permission === 'default'
        ? await Notification.requestPermission()
        : Notification.permission;
    const granted = permission === 'granted';
    localStorage.setItem(KEY, granted ? '1' : '0');
    setEnabled(granted);
  }, [enabled]);
  return {
    supported: supported(),
    enabled,
    blocked: supported() && Notification.permission === 'denied',
    toggle,
  };
}

/** A notification's title: what Claude did, and in which project. */
export function noticeTitle(what: 'new' | 'reply' | 'rewrote', project: string): string {
  const did =
    what === 'new'
      ? 'Claude has a question'
      : what === 'rewrote'
        ? 'Claude rewrote a card'
        : 'Claude replied';
  return project ? `${did} · ${project}` : did;
}

export function notify(title: string, body: string, tag: string, onClick?: () => void): void {
  if (!notificationsOn()) return;
  try {
    const n = new Notification(title, { body, tag });
    n.onclick = () => {
      window.focus();
      n.close();
      onClick?.();
    };
  } catch {
    // Some browsers only allow notifications from a service worker; skip quietly.
  }
}
