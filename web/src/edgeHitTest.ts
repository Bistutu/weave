import type { Point } from './layout.ts'
import type { Task } from './model.ts'
import type { FlowLink } from './outline.ts'
import type { TaskDetails } from './taskUndo.ts'

export type DependencyKind = 'blocks' | 'waits_for' | 'discovered_from'

export const dependencyKindLabels: Record<DependencyKind, string> = {
  blocks: '阻塞',
  waits_for: '等待',
  discovered_from: '发现自',
}

export interface BezierEdge {
  from: Point
  c1: Point
  c2: Point
  to: Point
}

export interface EdgeHit {
  link: FlowLink
  fromTask: Task
  toTask: Task
  kind: DependencyKind
  distance: number
  point: Point
}

export function dependencyEdgeKind(dependent: Task | undefined, prerequisiteId: number): DependencyKind {
  const kind = dependent?.dependencyEdges?.find(edge => edge.prerequisiteId === prerequisiteId)?.kind
  if (kind === 'waits_for' || kind === 'discovered_from') return kind
  return 'blocks'
}

export function isDependencyLink(link: FlowLink): boolean {
  return (link.style === 'resolved' || link.style === 'pending') &&
    Boolean(link.from.topic.task && link.to.topic.task)
}

export function pointToSegmentDistance(point: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  if (lenSq === 0) return Math.hypot(point.x - a.x, point.y - a.y)
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lenSq))
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy))
}

export function evalCubicBezier(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t
  const u2 = u * u
  const t2 = t * t
  const a = u2 * u
  const b = 3 * u2 * t
  const c = 3 * u * t2
  const d = t2 * t
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  }
}

export function sampleCubicBezier(p0: Point, p1: Point, p2: Point, p3: Point, steps = 16): Point[] {
  const count = Math.max(1, Math.round(steps))
  const points: Point[] = []
  for (let i = 0; i <= count; i++) {
    points.push(evalCubicBezier(p0, p1, p2, p3, i / count))
  }
  return points
}

export function pointToPolylineDistance(point: Point, points: readonly Point[]): number {
  if (points.length < 2) return Infinity
  let best = Infinity
  for (let i = 1; i < points.length; i++) {
    const dist = pointToSegmentDistance(point, points[i - 1], points[i])
    if (dist < best) best = dist
  }
  return best
}

export function pointToCubicBezierDistance(point: Point, edge: BezierEdge, steps = 16): number {
  return pointToPolylineDistance(point, sampleCubicBezier(edge.from, edge.c1, edge.c2, edge.to, steps))
}

export function linkBounds(points: readonly Point[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const p of points) {
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
  }
  return { minX, minY, maxX, maxY }
}

export function hitTestDependencyEdge(links: readonly FlowLink[], point: Point, tolerance = 8): EdgeHit | undefined {
  let best: EdgeHit | undefined
  for (const link of links) {
    if (!isDependencyLink(link) || link.points.length < 2) continue
    const box = linkBounds(link.points)
    if (point.x < box.minX - tolerance || point.x > box.maxX + tolerance ||
      point.y < box.minY - tolerance || point.y > box.maxY + tolerance) continue
    const distance = pointToPolylineDistance(point, link.points)
    if (distance <= tolerance && (!best || distance < best.distance)) {
      const fromTask = link.from.topic.task!
      const toTask = link.to.topic.task!
      best = { link, fromTask, toTask, kind: dependencyEdgeKind(toTask, fromTask.id), distance, point }
    }
  }
  return best
}

export function hitTestBezierEdges<T extends BezierEdge>(
  edges: readonly T[],
  point: Point,
  tolerance = 8,
  steps = 16,
): { edge: T; distance: number } | undefined {
  let best: { edge: T; distance: number } | undefined
  for (const edge of edges) {
    const minX = Math.min(edge.from.x, edge.c1.x, edge.c2.x, edge.to.x)
    const maxX = Math.max(edge.from.x, edge.c1.x, edge.c2.x, edge.to.x)
    const minY = Math.min(edge.from.y, edge.c1.y, edge.c2.y, edge.to.y)
    const maxY = Math.max(edge.from.y, edge.c1.y, edge.c2.y, edge.to.y)
    if (point.x < minX - tolerance || point.x > maxX + tolerance ||
      point.y < minY - tolerance || point.y > maxY + tolerance) continue
    const distance = pointToCubicBezierDistance(point, edge, steps)
    if (distance <= tolerance && (!best || distance < best.distance)) {
      best = { edge, distance }
    }
  }
  return best
}

export function buildDetailsWithoutDependency(task: Task, prerequisiteId: number): TaskDetails {
  const { projectId, title, owner, status, priority, markers, notes, link, links, dueAt, deferUntil, recurrenceRule, tags } = task
  return {
    projectId,
    title,
    owner,
    status,
    dependsOn: task.dependsOn.filter(id => id !== prerequisiteId),
    ...(priority ? { priority } : {}),
    ...(markers?.length ? { markers } : {}),
    ...(notes ? { notes } : {}),
    ...(link ? { link } : {}),
    ...(links?.length ? { links } : {}),
    ...(dueAt ? { dueAt } : {}),
    ...(deferUntil ? { deferUntil } : {}),
    ...(recurrenceRule ? { recurrenceRule } : {}),
    ...(tags?.length ? { tags } : {}),
  }
}
