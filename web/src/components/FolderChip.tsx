import { useEffect, useRef, useState } from 'react';
import type { SessionInfo } from '../api/types';
import { useHoverOpen } from '../hooks/useHoverOpen';
import { copyText } from '../lib/copy';
import { CheckIcon, CopyIcon, FolderIcon } from './Icons';

/** `/Users/ann/git/shop-api` → `shop-api`. */
const lastName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/**
 * The folder Claude works in: its last name only. Hovering (or focus) shows
 * the full path with a copy button; pressing the name copies it too.
 */
export function FolderChip({
  session,
}: {
  session: Pick<SessionInfo, 'name' | 'path' | 'fullPath'>;
}) {
  const full = session.fullPath ?? session.path ?? session.name;
  const { open, set, props } = useHoverOpen<HTMLSpanElement>();
  const [done, setDone] = useState<'copied' | 'failed' | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    set(true);
    setDone((await copyText(full)) ? 'copied' : 'failed');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setDone(null), 1500);
  };
  const said = done === 'copied' ? 'Copied' : done === 'failed' ? 'Could not copy' : 'Copy';
  return (
    <span className="folder" {...props}>
      <button
        type="button"
        className="session"
        aria-label={`Folder ${full}. Copy its path`}
        onClick={() => void copy()}
      >
        <FolderIcon />
        <span>{lastName(full)}</span>
      </button>
      {open && (
        <span className="folder__pop">
          <span className="folder__box">
            <span className="folder__label">Claude is working in</span>
            <span className="folder__row">
              <code className="folder__path">{full}</code>
              <button
                type="button"
                className="folder__copy"
                aria-label={done ? said : 'Copy full path'}
                onClick={() => void copy()}
              >
                {done === 'copied' ? <CheckIcon size={12} /> : <CopyIcon size={13} />}
                {said}
              </button>
            </span>
          </span>
        </span>
      )}
      <span className="sr" role="status">
        {done ? said : ''}
      </span>
    </span>
  );
}
