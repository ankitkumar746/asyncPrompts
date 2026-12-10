import type { GateReason } from '../api/client';

const HEADLINE: Record<GateReason, string> = {
  no_link: 'Open this page from Claude.',
  expired: 'This link has expired or was already used.',
  error: 'The asyncPrompts server is not answering.',
  restarted: 'asyncPrompts has restarted since this page was opened.',
  unknown_project: 'This page’s project isn’t open in asyncPrompts.',
};

/** Shown instead of the app when there is no valid session for this tab. */
export function Gate({ reason }: { reason: GateReason }) {
  return (
    <main className="gate">
      <div className="gate__sheet" role="alert">
        <p className="gate__brand">asyncPrompts</p>
        <h1>{HEADLINE[reason]}</h1>
        <p>
          asyncPrompts runs while a Claude session that uses it is open. Each link works once,
          within 2 hours. Ask Claude for a new asyncPrompts link.
        </p>
      </div>
    </main>
  );
}
