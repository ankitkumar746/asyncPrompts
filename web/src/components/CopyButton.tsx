import { useEffect, useRef, useState } from 'react';
import { copyText } from '../lib/copy';
import { cx } from '../lib/format';
import { CheckIcon, CopyIcon } from './Icons';

/**
 * A small copy button: puts `text()` on the clipboard and says "Copied" for a
 * moment (or why it couldn't).
 */
export function CopyButton({
  label,
  text,
  className,
}: {
  /** What it copies, e.g. "Copy message". */
  label: string;
  text: () => string;
  className?: string;
}) {
  const [done, setDone] = useState<'copied' | 'failed' | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    const ok = await copyText(text());
    setDone(ok ? 'copied' : 'failed');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setDone(null), 1500);
  };
  const shown = done === 'copied' ? 'Copied' : done === 'failed' ? 'Could not copy' : label;
  return (
    <button
      type="button"
      className={cx('copy', className, done && 'is-done')}
      aria-label={shown}
      data-tip={shown}
      onClick={() => void copy()}
    >
      {done === 'copied' ? <CheckIcon size={12} /> : <CopyIcon size={13} />}
    </button>
  );
}
