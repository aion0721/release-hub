import type { ServerStatePeriod } from "./types";

export function componentKey(value: string) {
  return value.trim().toLocaleLowerCase("ja");
}

export function overlapsServerState(periods: ServerStatePeriod[], candidate: ServerStatePeriod) {
  return periods.some((period) => period.id !== candidate.id &&
    componentKey(period.component) === componentKey(candidate.component) &&
    period.startAt < candidate.endAt && candidate.startAt < period.endAt);
}

export function serverStateLanes(periods: ServerStatePeriod[]) {
  const components = new Map<string, { component: string; periods: ServerStatePeriod[] }>();
  for (const period of periods) {
    const key = componentKey(period.component);
    const lane = components.get(key) ?? { component: period.component, periods: [] };
    lane.periods.push(period);
    components.set(key, lane);
  }
  return [...components.values()].map((lane) => ({
    component: lane.component,
    periods: lane.periods.sort((left, right) => left.startAt.localeCompare(right.startAt)),
  }));
}
