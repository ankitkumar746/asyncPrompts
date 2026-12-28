import { useEffect, useState } from 'react';
import { ApiError } from '../api/client';
import { useSession } from '../session';

interface Loaded {
  blob: Blob | null;
  url: string | null;
  /** `gone`: the hub no longer has it. */
  problem: 'gone' | 'failed' | null;
}

const LOADING: Loaded = { blob: null, url: null, problem: null };

/** An image of this project, fetched with the page's token (img tags can't send it). */
export function useAttachment(id: string): Loaded {
  const { client } = useSession();
  const [loaded, setLoaded] = useState(LOADING);
  useEffect(() => {
    let live = true;
    let url: string | undefined;
    client.attachment(id).then(
      (blob) => {
        if (!live) return;
        url = URL.createObjectURL(blob);
        setLoaded({ blob, url, problem: null });
      },
      (cause: unknown) => {
        const gone = cause instanceof ApiError && cause.status === 404;
        if (live) setLoaded({ ...LOADING, problem: gone ? 'gone' : 'failed' });
      },
    );
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [client, id]);
  return loaded;
}
