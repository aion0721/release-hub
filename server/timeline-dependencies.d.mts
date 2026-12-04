type DependencyNode = { id: number; successorIds?: number[] };

export function createsDependencyCycle(timeline: DependencyNode[], sourceId: number, targetId: number): boolean;
export function normalizeDependencies<T extends DependencyNode>(timeline: T[]): (T & { successorIds: number[] })[];
export function setTimelineDependencies<T extends DependencyNode>(timeline: T[], id: number, predecessorIds: number[], successorIds: number[]): T[] | null;
