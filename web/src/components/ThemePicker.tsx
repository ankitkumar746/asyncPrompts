import { useHoverOpen } from '../hooks/useHoverOpen';
import { type ThemeMode, useTheme } from '../lib/theme';
import { MoonIcon, SunIcon, SystemIcon } from './Icons';

const THEMES: { mode: ThemeMode; label: string; icon: typeof SunIcon }[] = [
  { mode: 'system', label: 'Match system', icon: SystemIcon },
  { mode: 'light', label: 'Light', icon: SunIcon },
  { mode: 'dark', label: 'Dark', icon: MoonIcon },
];

/**
 * The theme: only the one in use shows. Hovering (or focus, or a tap) slides
 * the others out to its left, over the bar, so nothing in it moves; picking
 * one or leaving closes it.
 */
export function ThemePicker() {
  const [theme, setTheme] = useTheme();
  const { open, set, props } = useHoverOpen<HTMLDivElement>();
  return (
    <div className="theme" {...props}>
      <fieldset
        className="theme__in"
        data-open={open || undefined}
        aria-label="Theme"
        // Picking closes it; a tap on the one icon opens it (touch has no hover).
        onPointerUp={() => set(!open)}
      >
        {THEMES.map(({ mode, label, icon: Icon }) => (
          <label key={mode} className="theme__opt" data-tip={label}>
            <input
              type="radio"
              name="theme"
              value={mode}
              checked={theme === mode}
              onChange={() => setTheme(mode)}
            />
            <Icon />
            <span className="sr">{label}</span>
          </label>
        ))}
      </fieldset>
    </div>
  );
}
