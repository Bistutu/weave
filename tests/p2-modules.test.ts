import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentClientTabs, selectedAgentProjects } from '../web/src/agentConnection.ts'
import { buildBranchClonePlan } from '../web/src/branchClone.ts'
import {
  escapeXml,
  exportScenePngBlob,
  exportSceneSvgBlob,
  readExportPalette,
  renderSceneToCanvas,
  renderSceneToSvg,
  triggerBlobDownload,
} from '../web/src/canvasExport.ts'
import type { CanvasExportContext, ExportPalette } from '../web/src/canvasExport.ts'
import { clientRectToSceneBox, findNodesInMarquee, normalizeMarqueeRect } from '../web/src/canvasMarquee.ts'
import { buildCommandPaletteItems } from '../web/src/commandPalette.ts'
import {
  detectInteropFormat,
  exportFormatURL,
  importInteropFile,
  importInteropText,
  interopFormats,
} from '../web/src/interopApi.ts'
import { runCloneBranch } from '../web/src/mindActions.ts'
import { indexTasks } from '../web/src/model.ts'
import type { Project, Task } from '../web/src/model.ts'
import { layoutOutline, outline, topicKey } from '../web/src/outline.ts'
import type { MindScene } from '../web/src/outline.ts'
import { flattenOutlineRows, nextOutlineKey, toggleOutlineCollapsed } from '../web/src/outlineView.ts'
import { buildTemplateTopics, findProjectTemplate, projectTemplates } from '../web/src/projectTemplates.ts'
import { findSpatialNeighbor } from '../web/src/spatialNavigation.ts'
import {
  fetchTaskRuns,
  latestTaskRun,
  runStatusLabel,
  safeArtifactLinks,
  safeArtifactUrl,
  shortCommitSha,
  submitTaskReview,
} from '../web/src/taskRuns.ts'
import { connectWorkspaceEvents, workspaceRevisionsURL } from '../web/src/workspaceEvents.ts'
import type { EventStreamLike } from '../web/src/workspaceEvents.ts'
import { runCloseInspector, runFocusTaskResult, runLocateInDiagram, runSwitchView } from '../web/src/workspaceActions.ts'
import type { AppActionHost } from '../web/src/workspaceActions.ts'
import { handleWorkspaceKey } from '../web/src/workspaceKeyboard.ts'
import type { WorkspaceKeyHost } from '../web/src/workspaceKeyboard.ts'

const projects: Project[] = [
  { id: 1, name: 'Weave', color: 'blue', version: 1, position: 1 },
  { id: 2, name: 'Docs', color: 'green', version: 1, position: 2 },
]

const sampleTasks: Task[] = [
  { id: 1, projectId: 1, parentId: 0, position: 10, title: '架构设计', owner: 'Alice', status: 'done', dependsOn: [], version: 1 },
  { id: 2, projectId: 1, parentId: 1, position: 10, title: '接口契约', owner: 'Bob', status: 'doing', priority: 'high', dependsOn: [], version: 1 },
  { id: 3, projectId: 1, parentId: 1, position: 20, title: '联调验收', owner: '', status: 'review', dependsOn: [2], version: 1 },
  { id: 4, projectId: 2, parentId: 0, position: 10, title: '编写文档', owner: '', status: 'todo', dependsOn: [], version: 1 },
]

test('selectedAgentProjects deduplicates and validates project allowlist', () => {
  assert.equal(agentClientTabs.length, 3)
  assert.deepEqual(selectedAgentProjects(1, [2, 1, 3]), [1, 2, 3])
  assert.deepEqual(selectedAgentProjects('', [2, 0, -1, 2]), [2])
  assert.deepEqual(selectedAgentProjects(1, [2, 99], new Set([1, 2])), [1, 2])
})

test('taskRuns helpers and API calls handle runs, review actions, and safe URLs', async () => {
  assert.equal(runStatusLabel('running'), '运行中')
  assert.equal(runStatusLabel('custom'), 'custom')
  assert.equal(shortCommitSha(), '')
  assert.equal(shortCommitSha('abc123'), 'abc123')
  assert.equal(shortCommitSha('0123456789abcdef'), '01234567')
  assert.equal(safeArtifactUrl(''), undefined)
  assert.equal(safeArtifactUrl('not a url'), undefined)
  assert.equal(safeArtifactUrl('javascript:alert(1)'), undefined)
  assert.equal(safeArtifactUrl('https://example.com/diff'), 'https://example.com/diff')
  assert.equal(safeArtifactUrl('weave://task/42'), 'weave://task/42')
  assert.deepEqual(safeArtifactLinks(undefined), [])
  assert.deepEqual(safeArtifactLinks([
    { url: 'https://example.com/pr/1', label: 'PR' },
    'https://example.com/raw',
    { url: 'javascript:alert(1)' },
  ]), [
    { url: 'https://example.com/pr/1', label: 'PR' },
    { url: 'https://example.com/raw', label: undefined },
  ])

  const runs = [{ id: 9, taskId: 3, agentName: 'claude-code', status: 'review', startedAt: '2026-12-19T00:00:00Z' }]
  assert.equal(latestTaskRun(runs)?.id, 9)
  assert.equal(latestTaskRun([]), undefined)

  const originalFetch = globalThis.fetch
  const calls: { url: string; method?: string; body?: string }[] = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method, body: typeof init?.body === 'string' ? init.body : undefined })
    if (String(input).endsWith('/runs')) {
      return new Response(JSON.stringify({ taskId: 3, runs }), { status: 200 })
    }
    return new Response(JSON.stringify({ revision: 5, action: 'approve', tasks: [sampleTasks[2]], unblockedTaskIds: [4] }), { status: 200 })
  }) as typeof fetch

  try {
    const fetched = await fetchTaskRuns(3)
    assert.equal(fetched.runs.length, 1)
    const approved = await submitTaskReview(3, { action: 'approve', version: 1, runId: 9, note: '  LGTM  ', requestId: 'req-1' })
    assert.equal(approved.action, 'approve')
    await submitTaskReview(3, { action: 'reject', version: 1 })
    assert.equal(calls[0].url, '/api/v1/tasks/3/runs')
    assert.equal(calls[1].url, '/api/v1/tasks/3/review')
    assert.equal(JSON.parse(calls[1].body!).note, 'LGTM')
    assert.equal(JSON.parse(calls[1].body!).runId, 9)
    assert.equal(JSON.parse(calls[2].body!).note, undefined)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('connectWorkspaceEvents uses sinceRevision on reconnect and handles fallback/close', async () => {
  assert.equal(workspaceRevisionsURL(), '/api/agent/v1/revisions?changes=1&ids=1')
  assert.equal(workspaceRevisionsURL(-1), '/api/agent/v1/revisions?changes=1&ids=1')
  assert.equal(workspaceRevisionsURL(42), '/api/agent/v1/revisions?changes=1&ids=1&sinceRevision=42')

  const created: { url: string; closed: boolean; es: EventStreamLike }[] = []
  const notices: unknown[] = []
  let fallbacks = 0
  let rev: number | undefined = 5

  const conn = connectWorkspaceEvents({
    resolveURL: path => path + '&resourceKey=k',
    getRevision: () => rev,
    onNotice: data => notices.push(data),
    onFallback: () => { fallbacks++ },
    delays: [5],
    createSource(url) {
      const entry = {
        url,
        closed: false,
        es: {
          onmessage: null as EventStreamLike['onmessage'],
          onerror: null as EventStreamLike['onerror'],
          onopen: null as EventStreamLike['onopen'],
          close() { entry.closed = true },
        },
      }
      created.push(entry)
      return entry.es
    },
  })

  assert.equal(created.length, 1)
  assert.equal(created[0].url, '/api/agent/v1/revisions?changes=1&ids=1&sinceRevision=5&resourceKey=k')
  created[0].es.onopen?.({})
  created[0].es.onmessage?.({ data: '{"revision":6}' })
  assert.deepEqual(notices, [{ revision: 6 }])
  created[0].es.onmessage?.({ data: 'not-json' })
  assert.equal(fallbacks, 1)

  rev = 12
  created[0].es.onerror?.({})
  assert.equal(created[0].closed, true)
  // Stale handler calls on closed source are ignored
  created[0].es.onopen?.({})
  created[0].es.onmessage?.({ data: '{"revision":99}' })
  created[0].es.onerror?.({})

  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(created.length, 2)
  assert.equal(created[1].url, '/api/agent/v1/revisions?changes=1&ids=1&sinceRevision=12&resourceKey=k')
  conn.close()
  assert.equal(created[1].closed, true)

  // Default EventSource constructor path
  const origES = globalThis.EventSource
  const urls: string[] = []
  globalThis.EventSource = class {
    onmessage = null
    onerror = null
    onopen = null
    constructor(url: string) { urls.push(url) }
    close() {}
  } as unknown as typeof EventSource
  try {
    const def = connectWorkspaceEvents({
      resolveURL: p => p,
      getRevision: () => undefined,
      onNotice: () => {},
      onFallback: () => {},
    })
    assert.equal(urls[0], '/api/agent/v1/revisions?changes=1&ids=1')
    def.close()
  } finally {
    globalThis.EventSource = origES
  }
})

test('findSpatialNeighbor exercises all 3 spatial tiers and skips non-task nodes', () => {
  const makeNode = (id: number, x: number, y: number, width = 100, height = 40, progress = false) => ({
    topic: {
      key: id ? topicKey(id) : 'p1',
      projectId: 1,
      title: 'T' + id,
      children: [],
      task: id ? { ...sampleTasks[0], id } : undefined,
    },
    x, y, width, height, rank: 0, layer: 2, step: 1, siblings: 1, children: [],
    ...(progress ? { progress: { done: 0, count: 1 } } : {}),
  })
  const makeScene = (nodes: ReturnType<typeof makeNode>[]): MindScene => ({
    layout: 'mind',
    root: nodes[0],
    nodes: new Map(nodes.map(n => [n.topic.key, n])),
    columns: [],
    headings: [],
    links: [],
    outgoing: new Map(),
    width: 1000,
    height: 1000,
    margin: 0,
    gap: 20,
  })

  // Missing or zero-size node
  const zeroScene = makeScene([makeNode(1, 0, 0, 0, 0)])
  assert.equal(findSpatialNeighbor(zeroScene, 'missing', 'ArrowRight'), undefined)
  assert.equal(findSpatialNeighbor(zeroScene, topicKey(1), 'ArrowRight'), undefined)

  // Single task + heading -> no candidate
  const aloneScene = makeScene([makeNode(1, 100, 100), makeNode(0, 100, 20, 100, 20, true)])
  assert.equal(findSpatialNeighbor(aloneScene, topicKey(1), 'ArrowUp'), undefined)

  // Tier 1: shadow overlap in all 4 directions
  const shadowScene = makeScene([
    makeNode(1, 200, 200),
    makeNode(2, 400, 210), // right shadow
    makeNode(3, 20, 205),  // left shadow
    makeNode(4, 210, 80),  // up shadow
    makeNode(5, 210, 340), // down shadow
  ])
  assert.equal(findSpatialNeighbor(shadowScene, topicKey(1), 'ArrowRight'), topicKey(2))
  assert.equal(findSpatialNeighbor(shadowScene, topicKey(1), 'ArrowLeft'), topicKey(3))
  assert.equal(findSpatialNeighbor(shadowScene, topicKey(1), 'ArrowUp'), topicKey(4))
  assert.equal(findSpatialNeighbor(shadowScene, topicKey(1), 'ArrowDown'), topicKey(5))

  // Tier 2: 45-degree cone (no perpendicular shadow overlap, within 90° cone)
  const coneScene = makeScene([
    makeNode(1, 300, 300, 60, 40),
    makeNode(2, 500, 400, 60, 40), // dx=+200, dy=+100 -> right cone
    makeNode(3, 100, 200, 60, 40), // dx=-200, dy=-100 -> left cone
    makeNode(4, 420, 100, 60, 40), // dx=+120, dy=-200 -> up cone
    makeNode(5, 180, 500, 60, 40), // dx=-120, dy=+200 -> down cone
    makeNode(6, 300, 300, 60, 40), // identical center (dx=0, dy=0) skipped in cone
  ])
  assert.equal(findSpatialNeighbor(coneScene, topicKey(1), 'ArrowRight'), topicKey(2))
  assert.equal(findSpatialNeighbor(coneScene, topicKey(1), 'ArrowLeft'), topicKey(3))
  assert.equal(findSpatialNeighbor(coneScene, topicKey(1), 'ArrowUp'), topicKey(4))
  assert.equal(findSpatialNeighbor(coneScene, topicKey(1), 'ArrowDown'), topicKey(5))

  // Tier 3: strict half-plane fallback (outside shadow & outside 45° cone)
  const halfRight = makeScene([makeNode(1, 100, 100, 60, 40), makeNode(2, 200, 500, 60, 40)])
  assert.equal(findSpatialNeighbor(halfRight, topicKey(1), 'ArrowRight'), topicKey(2))
  const halfLeft = makeScene([makeNode(1, 400, 100, 60, 40), makeNode(2, 260, 500, 60, 40)])
  assert.equal(findSpatialNeighbor(halfLeft, topicKey(1), 'ArrowLeft'), topicKey(2))
  const halfUp = makeScene([makeNode(1, 100, 400, 60, 40), makeNode(2, 500, 250, 60, 40)])
  assert.equal(findSpatialNeighbor(halfUp, topicKey(1), 'ArrowUp'), topicKey(2))
  const halfDown = makeScene([makeNode(1, 100, 100, 60, 40), makeNode(2, 500, 200, 60, 40)])
  assert.equal(findSpatialNeighbor(halfDown, topicKey(1), 'ArrowDown'), topicKey(2))
  assert.equal(findSpatialNeighbor(halfDown, topicKey(1), 'ArrowUp'), undefined)
})

test('outlineView flattens hierarchy, rollups, filter ancestry, collapse, and keyboard navigation', () => {
  const graph = outline(projects, sampleTasks)
  const idx = indexTasks(sampleTasks)
  const all = flattenOutlineRows(graph, idx, new Set())
  assert.equal(all.length, 6) // 2 projects + 4 tasks
  assert.equal(all[0].kind, 'project')
  assert.equal(all[1].rollup?.total, 2)
  assert.equal(all[1].rollup?.done, 2) // task 1 is done, so children inherit completion

  // Collapse task 1
  const collapsed = toggleOutlineCollapsed(new Set(), topicKey(1))
  assert.equal(collapsed.has(topicKey(1)), true)
  const afterCollapse = flattenOutlineRows(graph, idx, collapsed)
  assert.equal(afterCollapse.length, 4)
  assert.equal(toggleOutlineCollapsed(collapsed, topicKey(1)).has(topicKey(1)), false)

  // Filtered view keeps ancestor chain even when collapsed
  const filtered = flattenOutlineRows(graph, idx, collapsed, new Set([3]))
  assert.deepEqual(filtered.map(r => r.key), ['p1', topicKey(1), topicKey(3)])

  // Empty/missing root graph
  assert.deepEqual(flattenOutlineRows({ ...graph, root: 'missing' }, idx, new Set()), [])
  assert.deepEqual(nextOutlineKey([], 'x', 'ArrowDown'), {})
  assert.deepEqual(nextOutlineKey(all, 'unknown', 'ArrowDown'), { focusKey: all[0].key })
  assert.deepEqual(nextOutlineKey(all, all[2].key, 'Home'), { focusKey: all[0].key })
  assert.deepEqual(nextOutlineKey(all, all[0].key, 'End'), { focusKey: all[all.length - 1].key })
  assert.deepEqual(nextOutlineKey(all, all[0].key, 'ArrowDown'), { focusKey: all[1].key })
  assert.deepEqual(nextOutlineKey(all, all[1].key, 'ArrowUp'), { focusKey: all[0].key })
  assert.deepEqual(nextOutlineKey(all, all[1].key, 'ArrowLeft'), { toggleKey: all[1].key })
  assert.deepEqual(nextOutlineKey(all, all[2].key, 'ArrowLeft'), { focusKey: all[1].key })
  assert.deepEqual(nextOutlineKey(all, all[0].key, 'ArrowRight'), { focusKey: all[1].key })
  assert.deepEqual(nextOutlineKey(afterCollapse, topicKey(1), 'ArrowRight'), { toggleKey: topicKey(1) })
  assert.deepEqual(nextOutlineKey(all, all[2].key, 'ArrowRight'), {})
  assert.deepEqual(nextOutlineKey(all, all[0].key, 'ArrowLeft'), { toggleKey: all[0].key })
  assert.deepEqual(nextOutlineKey(afterCollapse, all[0].key, 'ArrowLeft'), { toggleKey: all[0].key })
  const leafOnly = [all[2]]
  assert.deepEqual(nextOutlineKey(leafOnly, all[2].key, 'ArrowLeft'), {})
})

test('branchClone builds deep clone plan and runCloneBranch delegates to pastePlan', async () => {
  const graph = outline(projects, sampleTasks)
  assert.throws(() => buildBranchClonePlan(graph, []))
  const cloned = buildBranchClonePlan(graph, [sampleTasks[0]])
  assert.equal(cloned.projectId, 1)
  assert.equal(cloned.parentId, 0)
  assert.equal(cloned.count, 3)
  const parsed = JSON.parse(cloned.planJson)
  assert.equal(parsed.items[0].title, '架构设计（副本）')
  assert.equal(parsed.items[1].title, '接口契约')
  assert.deepEqual(parsed.items[2].dependsOnKeys, [topicKey(2)])

  const notices: string[] = []
  const errors: string[] = []
  let pasted: { text: string; projectId: number; parentId?: number } | undefined
  await runCloneBranch(graph, [sampleTasks[0]], async (text, projectId, parentId) => {
    pasted = { text, projectId, parentId }
  }, text => notices.push(text), err => errors.push(err))
  assert.equal(pasted?.projectId, 1)
  assert.equal(notices.length, 1)
  assert.equal(errors.length, 0)

  await runCloneBranch(graph, [], async () => {}, () => {}, err => errors.push(err))
  assert.equal(errors.length, 1)
})

test('canvasMarquee normalizes rects, transforms coordinates, and finds intersecting task nodes', () => {
  assert.deepEqual(normalizeMarqueeRect({ x: 50, y: 80 }, { x: 10, y: 20 }), { x: 10, y: 20, width: 40, height: 60 })
  assert.deepEqual(
    clientRectToSceneBox({ x: 120, y: 140, width: 200, height: 100 }, { x: 20, y: 40 }, { left: 10, top: 20 }, { x: 10, y: 20 }, 2),
    { x: 50, y: 50, width: 100, height: 50 },
  )
  assert.deepEqual(
    clientRectToSceneBox({ x: 10, y: 10, width: 20, height: 20 }, { x: 0, y: 0 }, { left: 0, top: 0 }, { x: 0, y: 0 }, 0),
    { x: 10, y: 10, width: 20, height: 20 },
  )

  const graph = outline(projects, sampleTasks)
  const scene = layoutOutline(graph, new Set(), { layout: 'mind', index: indexTasks(sampleTasks) })
  assert.deepEqual(findNodesInMarquee(scene, { x: 0, y: 0, width: 0, height: 0 }), [])
  const hits = findNodesInMarquee(scene, { x: 0, y: 0, width: scene.width, height: scene.height })
  assert.ok(hits.includes(topicKey(1)))
  assert.ok(hits.includes(topicKey(2)))
  assert.ok(!hits.includes('p1'))
})

test('interopApi detects formats, formats URLs, and submits file/text imports', async () => {
  assert.equal(interopFormats.length, 4)
  assert.equal(detectInteropFormat('plan.MD'), 'markdown')
  assert.equal(detectInteropFormat('map.xmind'), 'xmind')
  assert.equal(detectInteropFormat('outline.OPML'), 'opml')
  assert.equal(detectInteropFormat('graph.mmd'), 'mermaid')
  assert.equal(detectInteropFormat('notes.txt'), undefined)

  assert.equal(exportFormatURL('markdown', 3), '/api/v1/export/markdown?projectId=3')
  assert.equal(exportFormatURL('mermaid', 3, 'flowchart'), '/api/v1/export/mermaid?projectId=3&format=flowchart')

  const originalFetch = globalThis.fetch
  const calls: { url: string; method?: string; body: unknown }[] = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method, body: init?.body })
    return new Response(JSON.stringify({ revision: 9, project: projects[0], taskCount: 3, edgeCount: 1 }), { status: 201 })
  }) as typeof fetch

  try {
    const file = new File(['# Demo'], 'demo.md', { type: 'text/markdown' })
    const r1 = await importInteropFile('markdown', file, { projectId: 1, parentId: 2, projectName: ' Demo ' })
    assert.equal(r1.taskCount, 3)
    assert.equal(calls[0].url, '/api/v1/import/markdown?projectId=1&parentId=2&projectName=Demo')

    await importInteropFile('xmind', file)
    assert.equal(calls[1].url, '/api/v1/import/xmind')

    const r2 = await importInteropText('mermaid', 'mindmap\n  root', { projectName: 'M' })
    assert.equal(r2.edgeCount, 1)
    assert.equal(calls[2].url, '/api/v1/import/mermaid')
    assert.deepEqual(JSON.parse(calls[2].body as string), { content: 'mindmap\n  root', projectName: 'M' })

    await importInteropText('opml', '<opml/>', { projectId: 1, parentId: 2 })
    assert.deepEqual(JSON.parse(calls[3].body as string), { content: '<opml/>', projectId: 1, parentId: 2 })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('canvasExport renders theme-aware SVG and HiDPI Canvas 2D output cleanly', async () => {
  assert.equal(escapeXml(`<a&b "c" 'd'>`), '&lt;a&amp;b &quot;c&quot; &apos;d&apos;&gt;')
  const palette: ExportPalette = {
    paper: 'rgb(255, 255, 255)',
    ink: 'rgb(35, 42, 46)',
    muted: 'rgb(92, 104, 112)',
    line: 'rgb(227, 232, 232)',
    brand: 'rgb(50, 78, 120)',
    font: 'system-ui, sans-serif',
    cards: {
      todo: { bg: 'rgb(244, 245, 246)', ink: 'rgb(96, 105, 114)' },
      doing: { bg: 'rgb(232, 242, 253)', ink: 'rgb(29, 99, 184)' },
      waiting: { bg: 'rgb(253, 248, 238)', ink: 'rgb(154, 103, 24)' },
      review: { bg: 'rgb(246, 243, 251)', ink: 'rgb(103, 80, 157)' },
      done: { bg: 'rgb(238, 248, 241)', ink: 'rgb(38, 116, 76)' },
      blocked: { bg: 'rgb(253, 242, 240)', ink: 'rgb(181, 67, 51)' },
    },
    links: {
      hierarchy: 'rgb(168, 183, 204)',
      resolved: 'rgb(150, 179, 169)',
      pending: 'rgb(196, 149, 119)',
    },
  }

  const longTasks: Task[] = [
    ...sampleTasks,
    { id: 5, projectId: 1, parentId: 2, position: 10, title: '这是一个非常长非常长非常长非常长非常长非常长非常长的多行任务标题测试截断逻辑', owner: '', status: 'todo', dependsOn: [], version: 1 },
    { id: 6, projectId: 1, parentId: 2, position: 20, title: '   ', owner: '', status: 'todo', dependsOn: [], version: 1 },
  ]
  const graph = outline(projects, longTasks)
  const idx = indexTasks(longTasks)
  const scene = layoutOutline(graph, new Set(), { layout: 'mind', index: idx })
  // Add a 1-point degenerate link and a 0-radius corner link to exercise all path branches
  scene.links.push({ from: scene.root, to: scene.root, style: 'pending', points: [{ x: 10, y: 10 }] })
  scene.links.push({ from: scene.root, to: scene.root, style: 'pending', points: [{ x: 10, y: 10 }, { x: 10, y: 10 }, { x: 30, y: 10 }] })

  const svg = renderSceneToSvg(scene, idx, palette, { title: 'Weave <Export>' })
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'))
  assert.ok(svg.includes('<title>Weave &lt;Export&gt;</title>'))
  assert.ok(svg.includes('stroke-dasharray="4 4"'))
  assert.ok(svg.includes('…'))

  const svgBlob = exportSceneSvgBlob(scene, idx, palette)
  assert.equal(svgBlob.type, 'image/svg+xml;charset=utf-8')

  // Empty scene fallback bounds
  const emptyScene: MindScene = {
    layout: 'mind', root: scene.root, nodes: new Map(), columns: [], headings: [], links: [], outgoing: new Map(),
    width: 100, height: 100, margin: 0, gap: 20,
  }
  assert.ok(renderSceneToSvg(emptyScene, idx, palette).includes('width="320"'))

  // Mock Canvas 2D context
  const ops: string[] = []
  const mockCtx: CanvasExportContext = {
    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textBaseline: 'alphabetic',
    save: () => ops.push('save'),
    restore: () => ops.push('restore'),
    scale: () => ops.push('scale'),
    translate: () => ops.push('translate'),
    fillRect: () => ops.push('fillRect'),
    beginPath: () => ops.push('beginPath'),
    moveTo: () => ops.push('moveTo'),
    lineTo: () => ops.push('lineTo'),
    arcTo: () => ops.push('arcTo'),
    quadraticCurveTo: () => ops.push('quad'),
    closePath: () => ops.push('close'),
    stroke: () => ops.push('stroke'),
    fill: () => ops.push('fill'),
    setLineDash: () => ops.push('dash'),
    fillText: () => ops.push('text'),
  }
  const dims = renderSceneToCanvas(mockCtx, scene, idx, palette)
  assert.ok(dims.width > 0 && dims.height > 0)
  assert.ok(ops.includes('fillRect') && ops.includes('text'))

  // Mock DOM for readExportPalette, exportScenePngBlob, triggerBlobDownload
  const origGetCS = globalThis.getComputedStyle
  const origDoc = globalThis.document
  const origURL = globalThis.URL
  globalThis.getComputedStyle = (() => ({
    getPropertyValue: (name: string) => name === '--ui-font' ? '' : 'rgb(1, 2, 3)',
  })) as unknown as typeof getComputedStyle
  let clicked = false
  let revoked = false
  let failBlob = false
  let noCtx = false
  globalThis.document = {
    createElement: (tag: string) => {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext: () => noCtx ? null : mockCtx,
          toBlob: (cb: (b: Blob | null) => void) => cb(failBlob ? null : new Blob(['png'], { type: 'image/png' })),
        }
      }
      return {
        href: '', download: '', rel: '',
        click: () => { clicked = true },
        remove: () => {},
      }
    },
    body: { appendChild: () => {} },
  } as unknown as Document
  const createObjectURL = URL.createObjectURL
  const revokeObjectURL = URL.revokeObjectURL
  URL.createObjectURL = () => 'blob:mock'
  URL.revokeObjectURL = () => { revoked = true }
  const origSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = ((fn: () => void) => { fn(); return 0 }) as unknown as typeof setTimeout

  try {
    const readPal = readExportPalette({} as Element)
    assert.equal(readPal.paper, 'rgb(1, 2, 3)')
    assert.equal(readPal.font, 'system-ui, sans-serif')
    const png = await exportScenePngBlob(scene, idx, palette)
    assert.equal(png.type, 'image/png')
    triggerBlobDownload(png, 'map.png')
    assert.equal(clicked, true)
    assert.equal(revoked, true)
    failBlob = true
    await assert.rejects(() => exportScenePngBlob(scene, idx, palette))
    noCtx = true
    await assert.rejects(() => exportScenePngBlob(scene, idx, palette))
  } finally {
    globalThis.getComputedStyle = origGetCS
    globalThis.document = origDoc
    URL.createObjectURL = createObjectURL
    URL.revokeObjectURL = revokeObjectURL
    globalThis.setTimeout = origSetTimeout
    void origURL
  }
})

test('projectTemplates returns all built-in templates and localizes titles', () => {
  assert.equal(projectTemplates.length, 4)
  assert.equal(findProjectTemplate('release').id, 'release')
  assert.equal(findProjectTemplate('unknown' as 'blank').id, 'blank')
  assert.deepEqual(buildTemplateTopics('blank'), [])
  const topics = buildTemplateTopics('agent-spec', s => `[EN] ${s}`)
  assert.ok(topics.length >= 6)
  assert.ok(topics[0].title.startsWith('[EN] '))
})

test('commandPalette, workspaceActions, and workspaceKeyboard cover P2 outline, clone, and interop paths', async () => {
  const ran: string[] = []
  const items = buildCommandPaletteItems({
    projects,
    tasks: sampleTasks,
    projectCounts: new Map([[1, 3], [2, 1]]),
    currentView: 'mind',
    theme: 'light',
    mindAlign: 'compact',
    t: s => s,
    switchView: v => ran.push('view:' + v),
    jumpToProject: id => ran.push('project:' + id),
    jumpToTask: id => ran.push('task:' + id),
    createTask: () => ran.push('newTask'),
    createProject: () => ran.push('newProject'),
    cycleTheme: () => ran.push('theme'),
    toggleMindAlign: () => ran.push('align'),
    openSettings: () => ran.push('settings'),
    createSnapshot: () => ran.push('snapshot'),
    hasSelectedTask: true,
    cloneBranch: () => ran.push('clone'),
    openInterop: tab => ran.push('interop:' + tab),
  })
  for (const id of ['view:outline', 'action:clone-branch', 'action:interop-export', 'action:interop-import']) {
    const item = items.find(entry => entry.id === id)
    assert.ok(item, `expected ${id}`)
    item.run()
  }
  assert.deepEqual(ran, ['view:outline', 'clone', 'interop:export', 'interop:import'])

  // workspaceKeyboard Escape closes interop dialog
  let interopClosed = false
  let prevented = false
  const keyHost: WorkspaceKeyHost = {
    openDialog: () => null,
    modalOpen: () => true,
    getUndoAction: () => undefined,
    inspectorTaskId: () => undefined,
    mind: () => undefined,
    hasSnapshot: () => true,
    settingsOpen: () => false,
    paletteOpen: () => false,
    interopOpen: () => true,
    navOpen: () => false,
    optionsOpen: () => false,
    projectMenuOpen: () => false,
    searchActive: () => false,
    showInspector: () => false,
    inLeaves: () => false,
    hasBranch: () => false,
    hasSelected: () => false,
    replayTaskChange: () => {},
    openSettings: () => {},
    addTask: () => {},
    showSearch: () => {},
    openHelp: () => {},
    closeSettings: () => {},
    closeInterop: () => { interopClosed = true },
    closeProjectMenu: () => {},
    closeNavigation: () => {},
    closeOptions: () => {},
    closeSearch: () => {},
    closeInspector: () => {},
    toggleTerminalView: () => {},
    returnToMap: () => {},
    clearSelection: () => {},
  }
  handleWorkspaceKey({
    key: 'Escape', defaultPrevented: false, isComposing: false, keyCode: 27,
    metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, target: null,
    preventDefault() { prevented = true },
  } as unknown as KeyboardEvent, keyHost)
  assert.equal(interopClosed, true)
  assert.equal(prevented, true)

  // workspaceActions outline switching, focusing, inspector closing, locate in diagram
  const navCalls: unknown[] = []
  const focusedOutline: number[] = []
  const detailsOpen = { value: true }
  const host = {
    state: { view: 'mind', project: 1, filter: 'all', priority: '', task: 2, owner: '', query: '', branch: null },
    detailsOpen,
    searchOpen: { value: false },
    visible: { value: sampleTasks },
    scope: { value: sampleTasks },
    index: { value: indexTasks(sampleTasks) },
    mind: { value: undefined },
    board: { value: undefined },
    outline: { value: { focusTask: (id: number) => { focusedOutline.push(id); return true } } },
    inspector: { value: undefined },
    leaveCanvas: () => true,
    navigate: (fields: Partial<AppActionHost['state']>) => {
      Object.assign(host.state, fields)
      navCalls.push(fields)
    },
    checkRoute: () => {},
    closePopups: () => {},
    previousView: () => undefined,
  } as unknown as AppActionHost

  await runSwitchView(host, 'outline')
  assert.equal(host.state.view, 'outline')
  await runFocusTaskResult(host, 2)
  assert.deepEqual(focusedOutline, [2])
  runCloseInspector(host, () => {})
  assert.equal(detailsOpen.value, false)
  assert.deepEqual(focusedOutline, [2, 2])
  await runLocateInDiagram(host, 2)
  assert.equal(host.state.view, 'mind')
})
