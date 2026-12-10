/**
 * Every project's page shares this origin's localStorage. Opening one project
 * must not delete another's drafts or filter: a project's keys go only once
 * its page hasn't been opened in this browser for as long as the hub keeps
 * resolved cards.
 */
const SEEN = 'asyncPrompts.seen';
const RETENTION_MS = 30 * 24 * 60 * 60_000;

/**
 * Record that `current`'s page is open now, and return which of `found`
 * (projects that have keys here) haven't been opened for 30 days. A project
 * seen for the first time starts its clock now.
 */
export function staleProjects(
  current: string,
  found: Iterable<string>,
  now = Date.now(),
): Set<string> {
  let seen: Record<string, number> = {};
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SEEN) ?? '{}');
    if (parsed && typeof parsed === 'object') seen = parsed as Record<string, number>;
  } catch {
    // Unreadable: start over (every clock starts now).
  }
  seen[current] = now;
  const stale = new Set<string>();
  for (const id of found) {
    if (id === current) continue;
    const at = seen[id];
    if (typeof at !== 'number') seen[id] = now;
    else if (now - at > RETENTION_MS) {
      stale.add(id);
      delete seen[id];
    }
  }
  try {
    localStorage.setItem(SEEN, JSON.stringify(seen));
  } catch {
    // Storage full: the clocks just don't move this time.
  }
  return stale;
}
