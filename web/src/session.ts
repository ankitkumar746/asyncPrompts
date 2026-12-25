import { createContext, use } from 'react';
import type { Client } from './api/client';
import type { ItemView } from './api/types';
import type { Reach } from './lib/reach';

/** What every card needs from the session it lives in. */
export interface SessionContextValue {
  client: Client;
  sessionId: string;
  /** Whether an answer sent now reaches Claude now. */
  reach: Reach;
  /** Whether a Claude session is open in the project's folder. */
  isOpen: boolean;
  /** Apply an item returned by the API without waiting for the SSE echo. */
  upsert: (item: ItemView) => void;
}

export const SessionContext = createContext<SessionContextValue | null>(null);

export function useSession(): SessionContextValue {
  const value = use(SessionContext);
  if (!value) throw new Error('useSession must be used inside <SessionContext>');
  return value;
}
