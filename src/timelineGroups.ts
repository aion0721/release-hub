import type { TimelineGroup, TimelineItem } from "./types";

// Neighboring hash buckets use distant hues, so names such as GroupA and GroupB are easier to distinguish.
const groupHues = Array.from({ length: 30 }, (_, index) => ((index * 13) % 30) * 12);

export function timelineGroupHue(name: string) {
  let hash = 2166136261;
  for (const char of name.trim().normalize("NFC")) {
    hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16777619);
  }
  return groupHues[(hash >>> 0) % groupHues.length];
}

export function timelineSections(items: TimelineItem[], groups: TimelineGroup[]) {
  const byGroup = new Map<number, TimelineItem[]>(groups.map((group) => [group.id, []]));
  const ungrouped: TimelineItem[] = [];
  for (const item of items) {
    const members = item.groupId === undefined ? undefined : byGroup.get(item.groupId);
    (members ?? ungrouped).push(item);
  }
  return [
    ...groups.map((group) => ({ id: group.id as number | null, name: group.name, items: byGroup.get(group.id) ?? [] })),
    { id: null, name: "未分類", items: ungrouped },
  ];
}

export function timelineNumbers(sections: ReturnType<typeof timelineSections>) {
  return new Map(sections.flatMap((section) => section.items.map((item, index) =>
    [item.id, section.id === null ? String(index + 1) : `${section.name}-${index + 1}`] as const
  )));
}
