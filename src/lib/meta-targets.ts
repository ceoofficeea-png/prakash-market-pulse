export interface MetaTarget {
  id: string;
}

/** Limit an optional selected account to IDs already discovered from the token. */
export function selectDiscoveredMetaTargets<T extends MetaTarget>(
  targets: T[],
  selectedId?: string | null,
): T[] {
  if (!selectedId) return targets;
  return targets.filter((target) => target.id === selectedId);
}