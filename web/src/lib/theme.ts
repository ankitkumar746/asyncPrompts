import { useCallback, useEffect, useState } from 'react';

export type ThemeMode = 'system' | 'light' | 'dark';
const KEY = 'asyncPrompts.theme';

const systemDark = () => window.matchMedia('(prefers-color-scheme: dark)').matches;

function apply(mode: ThemeMode) {
  const dark = mode === 'dark' || (mode === 'system' && systemDark());
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

/** Apply before React renders, so there's no flash of the wrong theme. */
export function initTheme(): ThemeMode {
  const mode = (localStorage.getItem(KEY) as ThemeMode | null) ?? 'system';
  apply(mode);
  return mode;
}

export function useTheme(): [ThemeMode, (mode: ThemeMode) => void] {
  const [mode, setMode] = useState<ThemeMode>(
    () => (localStorage.getItem(KEY) as ThemeMode | null) ?? 'system',
  );

  useEffect(() => {
    apply(mode);
    if (mode !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => apply('system');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [mode]);

  const set = useCallback((next: ThemeMode) => {
    localStorage.setItem(KEY, next);
    const root = document.documentElement;
    // Cross-fade colours on explicit switches only (not on first paint).
    root.classList.add('theme-transition');
    window.setTimeout(() => root.classList.remove('theme-transition'), 350);
    setMode(next);
  }, []);

  return [mode, set];
}
