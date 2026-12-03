export function createsDependencyCycle(timeline, sourceId, targetId) {
  const byId = new Map(timeline.map((item) => [item.id, item]));
  const pending = [targetId];
  const visited = new Set();
  while (pending.length) {
    const id = pending.pop();
    if (id === sourceId) return true;
    if (visited.has(id)) continue;
    visited.add(id);
    pending.push(...(byId.get(id)?.successorIds ?? []));
  }
  return false;
}

export function normalizeDependencies(timeline) {
  const normalized = timeline.map((item) => ({ ...item, successorIds: [] }));
  const ids = new Set(normalized.map((item) => item.id));
  for (const [index, item] of timeline.entries()) {
    if (!Array.isArray(item.successorIds)) continue;
    for (const id of new Set(item.successorIds)) {
      if (ids.has(id) && !createsDependencyCycle(normalized, item.id, id)) {
        normalized[index].successorIds.push(id);
      }
    }
  }
  return normalized;
}
