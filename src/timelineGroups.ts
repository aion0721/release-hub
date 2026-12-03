import type { TimelineGroup, TimelineItem } from "./types";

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
