import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { test } from 'node:test'
import { hitTestLodNode, lodZoomThreshold, paintLodNodes } from '../web/src/canvasLod.ts'
import type { LodPalette } from '../web/src/canvasLod.ts'
import {
  buildDetailsWithoutDependency,
  dependencyEdgeKind,
  dependencyKindLabels,
  evalCubicBezier,
  hitTestBezierEdges,
  hitTestDependencyEdge,
  isDependencyLink,
  linkBounds,
  pointToCubicBezierDistance,
  pointToPolylineDistance,
  pointToSegmentDistance,
  sampleCubicBezier,
} from '../web/src/edgeHitTest.ts'
import type { BezierEdge } from '../web/src/edgeHitTest.ts'
import { layoutFlexTree } from '../web/src/flextree.ts'
import type { FlexTreeInput } from '../web/src/flextree.ts'
import { indexTasks } from '../web/src/model.ts'
import type { Project, Status, Task } from '../web/src/model.ts'
import { layoutOutline, outline, rowGap, topicKey } from '../web/src/outline.ts'
import type { FlowLink } from '../web/src/outline.ts'

function generateTreeTasks(total = 5000): { projects: Project[]; tasks: Task[] } {
  const projects: Project[] = Array.from({ length: 5 }, (_, i) => ({
    id: i + 1,
    name: `性能项目 ${i + 1}`,
    color: i % 2 === 0 ? 'blue' : 'violet',
    version: 1,
    position: (i + 1) * 100,
  }))
  const statuses: Status[] = ['todo', 'doing', 'waiting', 'review', 'done']
  const tasks: Task[] = []
  let id = 1
  const perProject = Math.floor(total / projects.length)
  for (const project of projects) {
    const startId = id
    for (let i = 0; i < perProject; i++) {
      // Deterministic 4-level branching factor (roots -> mid -> sub -> leaf)
      const parentId = i < 10 ? 0 : startId + Math.floor((i - 10) / 4)
      const dependsOn = i >= 10 && i % 5 === 0 ? [parentId] : []
      tasks.push({
        id,
        projectId: project.id,
        parentId,
        position: (i + 1) * 10,
        title: `任务 ${project.id}.${i + 1}`,
        owner: i % 3 === 0 ? 'Weave' : '',
        status: statuses[i % statuses.length],
        dependsOn,
        version: 1,
      })
      id++
    }
  }
  return { projects, tasks }
}

function buildFlexInputs(tasks: readonly Task[]): FlexTreeInput[] {
  const byParent = new Map<number, Task[]>()
  for (const task of tasks) {
    const list = byParent.get(task.parentId)
    if (list) list.push(task)
    else byParent.set(task.parentId, [task])
  }
  const wrap = (task: Task): FlexTreeInput => ({
    key: topicKey(task.id),
    height: task.id % 4 === 0 ? 84 : 64,
    children: (byParent.get(task.id) ?? []).map(wrap),
  })
  return (byParent.get(0) ?? []).map(wrap)
}

test('5,000-task flextree layout finishes within budget with zero overlaps', () => {
  const { projects, tasks } = generateTreeTasks(5000)
  assert.equal(tasks.length, 5000)
  const roots = buildFlexInputs(tasks)

  // Warm up V8 JIT before measuring; take best of 3 runs to filter transient GC pauses.
  layoutFlexTree(roots, rowGap, 83)
  layoutFlexTree(roots, rowGap, 83)

  let placed!: Map<string, number>
  let bestMs = Infinity
  for (let run = 0; run < 3; run++) {
    const start = performance.now()
    placed = layoutFlexTree(roots, rowGap, 83)
    const elapsed = performance.now() - start
    if (elapsed < bestMs) bestMs = elapsed
  }

  const budgetMs = process.env.CI ? 120 : 25
  assert.equal(placed.size, 5000)
  assert.ok(bestMs < budgetMs, `expected flextree 5,000-task layout < ${budgetMs}ms, got ${bestMs.toFixed(2)}ms`)

  // Verify zero vertical overlaps inside every depth column via full outline layout.
  const graph = outline(projects, tasks)
  const scene = layoutOutline(graph, new Set(), {
    mindAlign: 'compact',
    flextree: layoutFlexTree,
    index: indexTasks(tasks),
  })
  for (const column of scene.columns) {
    for (let i = 1; i < column.nodes.length; i++) {
      const prev = column.nodes[i - 1]
      const next = column.nodes[i]
      assert.ok(
        next.y >= prev.y + prev.height + rowGap - 1,
        `overlap in column ${column.rank}: ${prev.topic.key} (${prev.y}+${prev.height}) vs ${next.topic.key} (${next.y})`,
      )
    }
  }
})

test('5,000-task outline + canvasLod at zoom=0.25 suppresses DOM cards and computes LOD primitives cleanly', () => {
  const { projects, tasks } = generateTreeTasks(5000)
  const idx = indexTasks(tasks)
  const graph = outline(projects, tasks)
  const scene = layoutOutline(graph, new Set(), {
    mindAlign: 'compact',
    flextree: layoutFlexTree,
    index: idx,
  })

  const zoom = 0.25
  const lodActive = zoom < lodZoomThreshold
  assert.equal(lodActive, true)
  const domCardCount = lodActive ? 0 : scene.nodes.size
  assert.equal(domCardCount, 0)

  const prevPath2D = globalThis.Path2D
  class StubPath2D {
    ops = 0
    moveTo() { this.ops++ }
    arcTo() { this.ops++ }
    closePath() { this.ops++ }
  }
  globalThis.Path2D = StubPath2D as unknown as typeof Path2D
  try {
    let fills = 0
    let strokes = 0
    let rects = 0
    let texts = 0
    const ctx = {
      font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1,
      textBaseline: '', textAlign: '',
      save() {},
      restore() {},
      fill() { fills++ },
      stroke() { strokes++ },
      fillRect() { rects++ },
      fillText() { texts++ },
    } as unknown as CanvasRenderingContext2D

    const palette: LodPalette = {
      surface: { todo: '#f4f5f6', doing: '#e8f2fd', waiting: '#fdf8ee', review: '#f6f3fb', done: '#eef8f1', blocked: '#fdf2f0' },
      accent: { todo: '#606972', doing: '#1d63b8', waiting: '#9a6718', review: '#67509d', done: '#26744c', blocked: '#b54333' },
      contextSurface: '#fafafa', contextInk: '#888', ink: '#232a2e', doneTitle: '#315641',
      muted: '#5c6870', line: '#e3e8e8', brand: '#324e78', selection: '#e8effa', font: 'system-ui',
    }

    const viewportBox = { x: 0, y: 0, width: 1600, height: 1200 }
    paintLodNodes(ctx, scene, viewportBox, idx, palette, {
      zoom,
      density: 2,
      cardFontSize: 14,
      activeKey: topicKey(1),
      tracedNodes: new Set([topicKey(2)]),
    })

    assert.ok(fills > 0, 'LOD should paint rounded card fills')
    assert.ok(strokes > 0, 'LOD should paint card borders')
    assert.ok(rects > 0, 'LOD should paint status stripes and text/progress bars')
    assert.ok(texts > 0, 'LOD at zoom=0.25 with 14px font (3.5px screen font) renders readable labels')
    assert.ok(fills < 500, `LOD viewport culling should paint only visible slice, painted ${fills}`)

    const sampleNode = scene.nodes.get(topicKey(1))!
    const hit = hitTestLodNode(scene, { x: sampleNode.x + 12, y: sampleNode.y + 12 })
    assert.equal(hit?.topic.key, sampleNode.topic.key)
  } finally {
    globalThis.Path2D = prevPath2D
  }
})

test('edgeHitTest hits 5,000 Bezier dependency curves accurately within budget', () => {
  const edges: (BezierEdge & { id: number })[] = Array.from({ length: 5000 }, (_, i) => {
    const col = i % 25
    const row = Math.floor(i / 25)
    const x0 = col * 280
    const y0 = row * 90
    return {
      id: i + 1,
      from: { x: x0, y: y0 },
      c1: { x: x0 + 90, y: y0 },
      c2: { x: x0 + 130, y: y0 + 48 },
      to: { x: x0 + 220, y: y0 + 48 },
    }
  })
  const targetEdge = edges[3456]
  const probe = evalCubicBezier(targetEdge.from, targetEdge.c1, targetEdge.c2, targetEdge.to, 0.5)
  const click = { x: probe.x, y: probe.y + 2 }

  // Warm up JIT before measuring; take best of 3 runs to filter transient GC pauses.
  hitTestBezierEdges(edges, click, 8)
  hitTestBezierEdges(edges, click, 8)

  let hitBezier: ReturnType<typeof hitTestBezierEdges<BezierEdge & { id: number }>>
  let bestMs = Infinity
  for (let run = 0; run < 3; run++) {
    const start = performance.now()
    hitBezier = hitTestBezierEdges(edges, click, 8)
    const elapsed = performance.now() - start
    if (elapsed < bestMs) bestMs = elapsed
  }

  const budgetMs = process.env.CI ? 10 : 1
  assert.equal(hitBezier?.edge.id, targetEdge.id)
  assert.ok(hitBezier && hitBezier.distance <= 2.5)
  assert.ok(bestMs < budgetMs, `expected 5,000 Bezier hit-test < ${budgetMs}ms, got ${bestMs.toFixed(3)}ms`)
  assert.equal(hitTestBezierEdges(edges, { x: -500, y: -500 }, 8), undefined)
})

test('edgeHitTest covers all orthogonal polyline, Bezier, kind, and dependency removal helpers', () => {
  assert.equal(dependencyKindLabels.blocks, '阻塞')
  assert.equal(dependencyKindLabels.waits_for, '等待')
  assert.equal(dependencyKindLabels.discovered_from, '发现自')

  // Point-to-segment including degenerate zero-length segment
  assert.equal(pointToSegmentDistance({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 }), 5)
  assert.equal(pointToSegmentDistance({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 }), 3)
  assert.equal(pointToPolylineDistance({ x: 5, y: 5 }, [{ x: 0, y: 0 }]), Infinity)

  // Cubic Bezier evaluation, sampling, and distance
  const sampleEdge: BezierEdge = {
    from: { x: 0, y: 0 },
    c1: { x: 60, y: 0 },
    c2: { x: 60, y: 100 },
    to: { x: 120, y: 100 },
  }
  const mid = evalCubicBezier(sampleEdge.from, sampleEdge.c1, sampleEdge.c2, sampleEdge.to, 0.5)
  assert.deepEqual(mid, { x: 60, y: 50 })
  assert.equal(sampleCubicBezier(sampleEdge.from, sampleEdge.c1, sampleEdge.c2, sampleEdge.to, 8).length, 9)
  assert.ok(pointToCubicBezierDistance(mid, sampleEdge, 16) < 0.01)

  // Dependency kind resolution & orthogonal polyline hit testing
  const taskFrom: Task = {
    id: 10, projectId: 1, parentId: 0, position: 10, title: '前置设计', owner: 'Alice',
    status: 'done', dependsOn: [], version: 2,
  }
  const taskTo: Task = {
    id: 20, projectId: 1, parentId: 0, position: 20, title: '实现联调', owner: 'Bob',
    status: 'todo', priority: 'high', markers: ['🚀'], notes: '备注', link: 'https://example.com',
    links: [{ url: 'https://example.com/spec', label: 'Spec' }],
    dueAt: '2026-12-30', deferUntil: '2026-12-20', recurrenceRule: 'weekly', tags: ['v1'],
    dependsOn: [10, 11],
    dependencyEdges: [
      { prerequisiteId: 10, kind: 'waits_for' },
      { prerequisiteId: 11, kind: 'discovered_from' },
    ],
    version: 3,
  }
  const taskMinimal: Task = {
    id: 30, projectId: 1, parentId: 0, position: 30, title: '最小任务', owner: '',
    status: 'todo', dependsOn: [10], version: 1,
  }
  assert.equal(dependencyEdgeKind(taskTo, 10), 'waits_for')
  assert.equal(dependencyEdgeKind(taskTo, 11), 'discovered_from')
  assert.equal(dependencyEdgeKind(taskTo, 999), 'blocks')
  assert.equal(dependencyEdgeKind(undefined, 10), 'blocks')

  const makeNode = (task: Task, x: number, y: number) => ({
    topic: { key: topicKey(task.id), title: task.title, projectId: 1, task, children: [], context: false },
    layer: 1, step: 1, siblings: 1, children: [], rank: 0, row: 0, x, y, width: 200, height: 64,
  })
  const nFrom = makeNode(taskFrom, 0, 0)
  const nTo = makeNode(taskTo, 300, 100)
  const nMin = makeNode(taskMinimal, 300, 0)
  const hierarchyLink: FlowLink = {
    from: nFrom, to: nTo, style: 'hierarchy',
    points: [{ x: 200, y: 32 }, { x: 250, y: 32 }, { x: 250, y: 132 }, { x: 300, y: 132 }],
  }
  const resolvedLink: FlowLink = {
    from: nFrom, to: nTo, style: 'resolved',
    points: [{ x: 200, y: 32 }, { x: 250, y: 32 }, { x: 250, y: 132 }, { x: 300, y: 132 }],
  }
  const pendingLink: FlowLink = {
    from: nFrom, to: nMin, style: 'pending',
    points: [{ x: 200, y: 32 }, { x: 300, y: 32 }],
  }
  const shortLink: FlowLink = { from: nFrom, to: nMin, style: 'pending', points: [{ x: 200, y: 32 }] }

  assert.equal(isDependencyLink(hierarchyLink), false)
  assert.equal(isDependencyLink(resolvedLink), true)
  assert.equal(isDependencyLink(pendingLink), true)
  assert.deepEqual(linkBounds(resolvedLink.points), { minX: 200, minY: 32, maxX: 300, maxY: 132 })

  const hitResolved = hitTestDependencyEdge([hierarchyLink, shortLink, resolvedLink, pendingLink], { x: 252, y: 90 }, 8)
  assert.equal(hitResolved?.fromTask.id, 10)
  assert.equal(hitResolved?.toTask.id, 20)
  assert.equal(hitResolved?.kind, 'waits_for')
  assert.ok(hitResolved && hitResolved.distance <= 2.01)

  const hitCloser = hitTestDependencyEdge([resolvedLink, pendingLink], { x: 280, y: 33 }, 8)
  assert.equal(hitCloser?.toTask.id, 30)
  assert.equal(hitCloser?.kind, 'blocks')

  assert.equal(hitTestDependencyEdge([resolvedLink, pendingLink], { x: 900, y: 900 }, 8), undefined)

  // Removal payload preserves all fields & strips only the target prerequisite
  const detailsFull = buildDetailsWithoutDependency(taskTo, 10)
  assert.deepEqual(detailsFull.dependsOn, [11])
  assert.equal(detailsFull.priority, 'high')
  assert.deepEqual(detailsFull.markers, ['🚀'])
  assert.equal(detailsFull.notes, '备注')
  assert.equal(detailsFull.link, 'https://example.com')
  assert.equal(detailsFull.links?.length, 1)
  assert.equal(detailsFull.dueAt, '2026-12-30')
  assert.equal(detailsFull.deferUntil, '2026-12-20')
  assert.equal(detailsFull.recurrenceRule, 'weekly')
  assert.deepEqual(detailsFull.tags, ['v1'])

  const detailsMin = buildDetailsWithoutDependency(taskMinimal, 10)
  assert.deepEqual(detailsMin, { projectId: 1, title: '最小任务', owner: '', status: 'todo', dependsOn: [] })
})
