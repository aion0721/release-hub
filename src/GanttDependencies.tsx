import { type PointerEvent, type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { createsDependencyCycle } from "../server/timeline-dependencies.mjs";
import type { TimelineItem } from "./types";

type Point = { x: number; y: number };
type Direction = "predecessor" | "successor";
type Anchor = { start: Point; end: Point; predecessor: Point; successor: Point };
type Draft = { itemId: number; direction: Direction; point: Point; targetId: number | null; valid: boolean };
type LayerProps = { items: TimelineItem[]; anchors: Map<number, Anchor>; draft: Draft | null };

export function GanttDependencyLayer({ items, anchors, draft }: LayerProps) {
  const arrowId = useId();
  const origin = draft && anchors.get(draft.itemId)?.[draft.direction];
  const destination = draft && draft.targetId !== null
    ? anchors.get(draft.targetId)?.[draft.direction === "predecessor" ? "end" : "start"] : undefined;
  return <svg className="gantt-dependency-layer" aria-hidden="true">
    <defs><marker id={arrowId} viewBox="0 0 8 8" refX="8" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M 0 0 L 8 4 L 0 8 Z" /></marker></defs>
    {items.flatMap((item) => (item.successorIds ?? []).map((id) => {
      const start = anchors.get(item.id)?.successor;
      const end = anchors.get(id)?.start;
      if (!start || !end) return null;
      return <path key={`${item.id}-${id}`} data-dependency={`${item.id}-${id}`}
        d={`M ${start.x} ${start.y} V ${start.y + 5} H ${end.x - 12} V ${end.y} H ${end.x}`}
        markerEnd={`url(#${arrowId})`} />;
    }))}
    {draft && origin && <>
      <line className={draft.valid ? "valid" : undefined} x1={origin.x} y1={origin.y}
        x2={destination?.x ?? draft.point.x} y2={destination?.y ?? draft.point.y} />
      {destination && <circle className={draft.valid ? "valid" : "invalid"} cx={destination.x} cy={destination.y} r="5" />}
    </>}
  </svg>;
}

export function useGanttDependencies(
  chartRef: RefObject<HTMLDivElement | null>,
  items: TimelineItem[],
  draftTimes: object,
  disabled: boolean,
  onConnect: (sourceId: number, targetId: number) => void,
) {
  const [anchors, setAnchors] = useState(new Map<number, Anchor>());
  const [draft, setDraft] = useState<Draft | null>(null);
  const drag = useRef<{ pointerId: number; origin: Point; moved: boolean } | null>(null);
  const suppressClick = useRef(false);

  useLayoutEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const bars = [...chart.querySelectorAll<HTMLElement>("[data-dependency-bar]")];
    const measure = () => {
      const bounds = chart.getBoundingClientRect();
      setAnchors(new Map(bars.map((bar) => {
        const rect = bar.getBoundingClientRect();
        const y = rect.top - bounds.top;
        return [Number(bar.dataset.dependencyBar), {
          start: { x: rect.left - bounds.left, y: y + rect.height / 2 },
          end: { x: rect.right - bounds.left, y: y + rect.height / 2 },
          predecessor: { x: rect.left - bounds.left - 10, y: y + rect.height + 10 },
          successor: { x: rect.right - bounds.left + 10, y: y + rect.height + 10 },
        }];
      })));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(chart);
    for (const lane of chart.querySelectorAll(".work-gantt-lane")) observer.observe(lane);
    return () => observer.disconnect();
  }, [chartRef, items, draftTimes]);

  function locate(event: PointerEvent<HTMLButtonElement>, item: TimelineItem, direction: Direction): Draft | null {
    const chart = chartRef.current;
    if (!chart) return null;
    const rect = chart.getBoundingClientRect();
    const bar = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-dependency-bar]");
    const targetId = bar && chart.contains(bar) ? Number(bar.dataset.dependencyBar) : null;
    const [sourceId, successorId] = direction === "predecessor" ? [targetId, item.id] : [item.id, targetId];
    const source = items.find(({ id }) => id === sourceId);
    return {
      itemId: item.id,
      direction,
      point: { x: Math.max(0, Math.min(rect.width, event.clientX - rect.left)), y: Math.max(0, Math.min(rect.height, event.clientY - rect.top)) },
      targetId,
      valid: Boolean(source && successorId !== null && !source.successorIds?.includes(successorId) &&
        !createsDependencyCycle(items, source.id, successorId)),
    };
  }

  function handle(item: TimelineItem, direction: Direction, onEdit: (item: TimelineItem) => void) {
    function cancel(event: PointerEvent<HTMLButtonElement>) {
      if (drag.current?.pointerId !== event.pointerId) return;
      suppressClick.current = drag.current.moved;
      drag.current = null;
      setDraft(null);
    }
    return {
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        if (disabled || event.button !== 0 || drag.current) return;
        suppressClick.current = false;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, origin: { x: event.clientX, y: event.clientY }, moved: false };
      },
      onPointerMove(event: PointerEvent<HTMLButtonElement>) {
        const active = drag.current;
        if (!active || active.pointerId !== event.pointerId) return;
        active.moved ||= Math.hypot(event.clientX - active.origin.x, event.clientY - active.origin.y) >= 4;
        if (active.moved) setDraft(locate(event, item, direction));
      },
      onPointerUp(event: PointerEvent<HTMLButtonElement>) {
        if (drag.current?.pointerId !== event.pointerId) return;
        const result = drag.current.moved ? locate(event, item, direction) : null;
        cancel(event);
        if (!disabled && result?.valid && result.targetId !== null) {
          if (direction === "predecessor") onConnect(result.targetId, item.id);
          else onConnect(item.id, result.targetId);
        }
      },
      onPointerCancel: cancel,
      onLostPointerCapture: cancel,
      onClick(event: React.MouseEvent<HTMLButtonElement>) {
        if (event.detail === 0 || !suppressClick.current) onEdit(item);
        suppressClick.current = false;
      },
    };
  }

  return { handle, layer: { items, anchors, draft } };
}
