/** `key` moved `by` places within its group (clamped): the group's new key order. */
export function movedBy(group: readonly string[], key: string, by: number): string[] {
  const from = group.indexOf(key);
  if (from < 0) return [...group];
  const to = Math.max(0, Math.min(group.length - 1, from + by));
  return movedTo(group, key, to);
}

/** `key` placed at index `to` of the group without it: the group's new key order. */
export function movedTo(group: readonly string[], key: string, to: number): string[] {
  const rest = group.filter((k) => k !== key);
  rest.splice(Math.max(0, Math.min(rest.length, to)), 0, key);
  return rest;
}
