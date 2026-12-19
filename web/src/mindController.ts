import { nextTick } from 'vue'
import type { Component, ComputedRef, Ref, ShallowRef } from 'vue'
import { message } from './api.ts'
import type { PlanFormat } from './branchClipboard.ts'
import type { DragPromoteState } from './canvasDrop.ts'
import type { BranchDrop } from './canvasLinks.ts'
import { readTextPaste } from './clipboardInput.ts'
import { inheritsCompletion, toggledCompletion } from './completion.ts'
import type { createInlineEditor, InlineEdit } from './inlineDraft.ts'
import type { Point } from './layout.ts'
import { handleMindKey } from './mindKeyboard.ts'
import type { Change, Placement, Project, Status, Task, TaskBatch, TaskIndex, TopicMoveGroup } from './model.ts'
import { outline, topicKey, topicsInScope, wouldNestInItself, workspaceKey } from './outline.ts'
import type { FlowLayout, MindNode, MindScene, Outline, Topic, TopicAction } from './outline.ts'
import type { CardSize } from './preferences.ts'
import { isMac } from './shortcuts.ts'
import type { TaskMarks, TaskWrite } from './taskUndo.ts'
import type { CameraFrame } from './useMindCamera.ts'
import type { CanvasFolds } from './useCanvasFolds.ts'
import type { EdgePopoverAnchor } from './EdgePopover.vue'

export interface MindState {
  props: {
    projects: Project[]; tasks: Task[]; layout: FlowLayout; results?: Task[]; projectId?: number; branch: number | null
    terminals?: typeof import('./terminalTopics.ts')
    outlineProjections?: typeof import('./outlineProjections.ts')
    loadOutlineProjections: () => Promise<void>
    selected: number | null; index: TaskIndex; theme: 'light' | 'dark'; changing: boolean
    cardSize: CardSize; cardWidth: number | null; cardHeight: number | null; cardFontSize: number
    folds: CanvasFolds; inspecting: boolean
    create: (batch: TaskBatch, published?: () => void) => Promise<Change>; refresh: () => Promise<void>
    writeTask: (task: Task, mutation: TaskWrite) => Promise<Change | undefined>
    writeTopicGroups: (moves: TopicMoveGroup[], id: number) => Promise<Change | undefined>
    captureViewFocus: () => () => boolean
    pastePlan: (text: string, projectId: number, parentId?: number) => Promise<void>
  }
  emit: (event: string, ...args: unknown[]) => void
  camera: {
    viewport: Ref<HTMLElement | undefined>
    visible: ComputedRef<MindNode[]>
    zoom: Ref<number>
    origin: ComputedRef<Point>
    extent: ComputedRef<{ width: number; height: number }>
    frame: ShallowRef<CameraFrame>
    poses: ShallowRef<ReadonlyMap<string, Point> | undefined>
    faded: ShallowRef<ReadonlyMap<string, number> | undefined>
    reveal: (key: string, selector?: string, center?: boolean, anchored?: boolean) => Promise<unknown>
    panTo: (left: number, top: number) => void
    wasDrag: () => boolean
    holdPosition: (from: string, key?: string) => void
    prepareFold: () => Promise<unknown> | undefined
    prepareDrop: () => Promise<unknown> | undefined
    dropTools: () => typeof import('./canvasDrop.ts') | undefined
    clientToScene: (clientX: number, clientY: number) => Point | undefined
  }
  base: ComputedRef<Outline>
  display: ComputedRef<Outline>
  scene: ComputedRef<MindScene>
  diagramKey: ComputedRef<string>
  reviewing: ComputedRef<boolean>
  solo: ComputedRef<boolean>
  active: Ref<string>
  activeTopic: ComputedRef<Topic | undefined>
  activeTask: ComputedRef<Task | undefined>
  selectedKeys: ShallowRef<ReadonlySet<string> | undefined>
  revealedColumns: ShallowRef<Set<string>>
  resizing: ShallowRef<{ id: number; axis: 'x' | 'y'; pointer: number; pos: number; start: number; size: number } | undefined>
  inline: ShallowRef<InlineEdit | undefined>
  openingInline: ShallowRef<{ scope?: string } | undefined>
  InlineTopicForm: ShallowRef<Component | undefined>
  text: Ref<string>
  busy: Ref<boolean>
  error: Ref<string>
  conflict: Ref<boolean>
  help: Ref<boolean>
  overviewOpen: Ref<boolean>
  chooser: ShallowRef<{ task: Task; roots: Task[] } | undefined>
  pendingDeletion: ShallowRef<Task | undefined>
  menuContent: ShallowRef<Component | undefined>
  menuAnchor: ShallowRef<{ view: DOMRectReadOnly; bounds: DOMRectReadOnly; statusOnly: boolean } | undefined>
  markContent: ShallowRef<Component | undefined>
  markAnchor: ShallowRef<{ view: DOMRectReadOnly; bounds: DOMRectReadOnly } | undefined>
  edgePopover: ShallowRef<EdgePopoverAnchor | undefined>
  edgeHover: Ref<boolean>
  notice: Ref<string>
  dragged: ShallowRef<{ source: string; branches: Task[]; keys: Set<string> } | undefined>
  drop: ShallowRef<BranchDrop | undefined>
  dragPoint: ShallowRef<Point | undefined>
  promoteState: ShallowRef<DragPromoteState | undefined>
  hoveredTopic: Ref<string | undefined>
  openedForDrag: ShallowRef<Set<string> | undefined>
  marquee: ShallowRef<{ left: number; top: number; width: number; height: number } | undefined>
  groupForTask: (key: string) => ReturnType<typeof import('./completedGroups.ts').groupCompletedNodes>['byTask'] extends Map<string, infer G> ? G | undefined : never
  choose: (key: string, focus?: boolean, keepSelection?: boolean, anchored?: boolean) => void
  revealCompleted: (key: string) => void
  focusTopic: (id: number, focus?: boolean) => boolean
  focusViewport: () => void
  closeMenu: () => void
  invalidateInlineOpening: () => void
  setInlineRequest: (req: object | undefined) => void
  getInlineRequest: () => object | undefined
  nextMenuRequest: () => number
  getMenuRequest: () => number
}

const draftPrefix = 'parallel.topicDraft.'
const cardSelector = (key: string) => '[data-mind-key="' + key + '"]'

export function createMindController(s: MindState) {
  let inlineEditor: ReturnType<typeof createInlineEditor> | undefined
  let dragCtrl: ReturnType<typeof import('./canvasDrop.ts')['createMindDragController']> | undefined
  let marqueeSuppressClick = false
  const loadFold = () => import('./foldViewport.ts')
  const loadMove = () => import('./topicMove.ts')
  const loadDraft = () => import('./inlineDraftRecord.ts')
  const loadMindAct = () => import('./mindActions.ts')
  let edgeHitMod: typeof import('./edgeHitTest.ts') | undefined
  const loadEdgeHit = () => edgeHitMod ? Promise.resolve(edgeHitMod) : import('./edgeHitTest.ts').then(m => edgeHitMod = m)

  const menuOpen = () => Boolean(s.menuAnchor.value || s.markAnchor.value)
  const locked = () => s.busy.value || s.props.changing
  const selectedRoots = () => s.selectedKeys.value
    ? [...topicsInScope(s.base.value, s.selectedKeys.value)].flatMap(topic => topic.task && s.selectedKeys.value!.has(topic.key) ? [topic.task] : [])
    : []
  const moveRoots = () => s.activeTask.value
    ? s.selectedKeys.value?.has(s.active.value) ? selectedRoots() : [s.activeTask.value] : []
  const moveGraph = () => s.base.value.root === workspaceKey ? s.base.value : outline(s.props.projects, s.props.tasks)

  const motionCtx = {
    diagramKey: s.diagramKey, scene: s.scene, base: s.base, active: s.active, solo: s.solo, display: s.display,
    viewport: s.camera.viewport, reviewing: s.reviewing, inline: s.inline, busy: s.busy, error: s.error, chooser: s.chooser,
    selectedKeys: s.selectedKeys, revealedColumns: s.revealedColumns, props: s.props, camera: s.camera,
    groupForTask: s.groupForTask, choose: s.choose, closeMenu: s.closeMenu, focusTopic: s.focusTopic,
    clearFilters: () => s.emit('clearFilters'), clearBranch: () => s.emit('branch', null), selectTask: (id: number) => s.emit('select', id),
  }

  function closeActions() { s.closeMenu(); void s.camera.reveal(s.active.value, cardSelector(s.active.value)) }
  function closeHelp() { s.help.value = false; if (s.scene.value.nodes.get(s.active.value)?.width) closeActions(); else void nextTick(s.focusViewport) }
  function closeOverview() { s.overviewOpen.value = false; s.focusViewport() }
  function toggleOverview() { s.invalidateInlineOpening(); overviewOpenToggle() }
  function overviewOpenToggle() { if (s.overviewOpen.value) closeOverview(); else s.overviewOpen.value = true }

  const menuGuard = (target: Element | Event) => {
    const anchor = target instanceof Element ? target : target.currentTarget as Element | null
    return !anchor || s.busy.value || s.inline.value ? undefined : anchor
  }
  const menuOpenArgs = () => [s.nextMenuRequest, s.getMenuRequest, s.invalidateInlineOpening, closeActions] as const
  async function openActions(key: string, target: Element | Event, statusOnly = false) {
    const anchor = menuGuard(target)
    if (!anchor) return
    try {
      const mod = await import('./TopicMenu.vue')
      s.menuContent.value ??= mod.default
      await mod.runOpenMenu(key, anchor, statusOnly, motionCtx as never, s.menuAnchor, ...menuOpenArgs())
    } catch (e) { s.error.value = message(e) }
  }
  async function openMarks(key: string, target: Element | Event) {
    const anchor = menuGuard(target)
    if (!anchor) return
    const mod = await import('./TaskMarkPopover.vue')
    s.markContent.value ??= mod.default
    await mod.openMarkPopover(key, anchor, motionCtx as never, s.markAnchor, ...menuOpenArgs())
  }

  function toggleSelected(key: string, keyboard = false) {
    const previous = s.selectedKeys.value ?? (!keyboard && s.activeTask.value ? [s.active.value] : [])
    const next = new Set(previous)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    s.selectedKeys.value = next
    s.choose(key, true, true)
  }

  async function showCompleted(node: MindNode) { if (node.completed) await (await loadFold()).runShowCompleted(motionCtx as never, node) }
  async function foldCompleted(id = s.active.value) { await (await loadFold()).runFoldCompleted(motionCtx as never, id) }
  async function toggle(key: string) { await (await loadFold()).runMindToggle(motionCtx as never, key) }

  async function loadInlineEditor(current: () => boolean) {
    if (inlineEditor) return inlineEditor
    const mod = await import('./InlineTopicForm.vue')
    if (!current()) return
    s.InlineTopicForm.value = mod.default
    return inlineEditor = mod.createInlineEditor({
      scope: s.diagramKey, outline: s.base, edit: s.inline, title: s.text, conflict: s.conflict,
      busy: s.busy, error: s.error, notice: s.notice,
      revealCompleted: s.revealCompleted, focusTask: s.focusTopic,
      revealInput: key => s.camera.reveal(key, '[data-topic-editor]') as Promise<HTMLElement | null | undefined>,
      revealSelection: () => { void s.camera.reveal(s.active.value, cardSelector(s.active.value)) },
      actions: s.props,
    }, draftPrefix, () => import('./inlineWrites.ts'))
  }

  async function beginInline(draft: InlineEdit, label: string) {
    if (s.inline.value || s.openingInline.value || s.busy.value) return
    const m = await loadMindAct()
    await m.runBeginInline(draft, label, {
      viewport: s.camera.viewport, diagramKey: s.diagramKey, active: s.active, error: s.error,
      menuOpen: { get value() { return menuOpen() } } as Ref<boolean>,
      closeMenu: s.closeMenu, loadOutlineProjections: s.props.loadOutlineProjections, loadInlineEditor,
      openPending() {
        const pending: { scope?: string } = {}
        s.setInlineRequest(pending); s.openingInline.value = pending
        return {
          current: () => s.getInlineRequest() === pending && pending.scope === s.diagramKey.value && !!s.camera.viewport.value,
          setScope: sc => { pending.scope = sc },
          release: () => { if (s.getInlineRequest() === pending) s.invalidateInlineOpening() },
        }
      },
    })
  }

  async function start(action: 'before' | 'after' | 'child', key = s.active.value) {
    if (s.inline.value || s.openingInline.value || s.busy.value) return
    const { resolveStartDraft } = await loadDraft()
    const draft = resolveStartDraft(s.base.value, action, key, s.props.branch, Boolean(s.props.results),
      () => s.emit('createTask'), () => s.emit('branch', null), () => s.emit('clearFilters'))
    if (draft) await beginInline(draft, '')
  }

  async function rename(task = s.activeTask.value) {
    if (task) await beginInline({ key: topicKey(task.id), task }, task.title)
  }

  function canResumeInline() {
    return !s.reviewing.value && !s.openingInline.value && !s.inline.value && !s.props.results && !s.busy.value && !menuOpen()
  }

  async function resumeInline() {
    if (!canResumeInline()) return
    const diagram = s.diagramKey.value, scope = draftPrefix + diagram
    try { if (!Object.keys(localStorage).some(k => k === scope || k.startsWith(scope + '.'))) return } catch { return }
    const pending = {}
    s.setInlineRequest(pending)
    const current = () => s.getInlineRequest() === pending && diagram === s.diagramKey.value && !!s.camera.viewport.value && canResumeInline()
    const { runResumeInline } = await loadDraft()
    await runResumeInline(scope, current, s.props.loadOutlineProjections, () => loadInlineEditor(current),
      () => s.base.value, text => { s.error.value = text }, () => { if (s.getInlineRequest() === pending) s.invalidateInlineOpening() })
  }

  function commitInline() { return inlineEditor?.commit(false) ?? true }

  async function selectNode(event: MouseEvent, node: MindNode) {
    event.stopPropagation()
    if (!s.inline.value) s.invalidateInlineOpening()
    else if (!await commitInline()) return
    if (!s.reviewing.value && node.topic.task && (isMac ? event.metaKey : event.ctrlKey)) toggleSelected(node.topic.key)
    else s.choose(node.topic.key)
  }

  async function move(task: Task, target: Placement, branches = [task]) {
    if (!s.busy.value && !s.inline.value) await (await loadMove()).runTopicMove(motionCtx as never, task, target, branches)
  }

  function arrange(action: TopicAction, key = s.active.value) {
    if (!s.busy.value && !s.inline.value) void loadMove().then(m => m.runArrange(motionCtx as never, key, action))
  }

  function focusBranch() {
    if (!s.activeTask.value || s.busy.value || s.inline.value || s.activeTask.value.id === s.props.branch) return
    s.closeMenu()
    s.emit('branch', s.activeTask.value.id)
    void s.camera.reveal(s.active.value, cardSelector(s.active.value), true)
  }

  function setStatus(task: Task, status: Status) {
    if (s.props.changing || s.busy.value || s.inline.value || inheritsCompletion(task, s.props.index)) return
    const key = topicKey(task.id)
    if (s.active.value !== key) s.choose(key, false)
    s.closeMenu()
    void s.camera.reveal(key, '[data-task="' + task.id + '"]')
    s.emit('status', task, status)
  }

  const toggleDone = (task: Task) => setStatus(task, toggledCompletion(task.status))
  const markTask = (task: Task, marks: TaskMarks) => { if (!locked() && !s.inline.value) s.emit('marks', task, marks) }

  function beginResize(event: PointerEvent, node: MindNode) {
    if (event.button !== 0 || !node.topic.task || s.resizing.value) return
    const el = event.currentTarget as HTMLElement
    el.setPointerCapture(event.pointerId)
    void loadMindAct().then(m => m.runBeginResize(event, el, node, 'x', s.props, s.camera.zoom, s.resizing, s.camera, resizeCard))
  }

  function resizeCard(_axis: 'x' | 'y', key: string, value: number | null) {
    if (value === s.props.cardWidth) return
    s.camera.holdPosition(key)
    s.emit('cardWidth', value)
    void s.camera.reveal(key)
  }

  async function blank(event: MouseEvent) {
    if (marqueeSuppressClick) { marqueeSuppressClick = false; return }
    if (s.camera.wasDrag() || (event.target as HTMLElement).closest('[data-mind-key],button,form,.edge-popover')) return
    if (!s.inline.value) s.invalidateInlineOpening()
    else if (!await commitInline()) return
    s.active.value = s.scene.value.root.topic.key
    s.selectedKeys.value = undefined
    s.emit('select', null)
    s.closeMenu()
    s.focusViewport()
  }

  function closeEdgePopover() {
    s.edgePopover.value = undefined
    s.focusViewport()
  }

  function jumpToEdgeTask(taskId: number) {
    s.edgePopover.value = undefined
    s.focusTopic(taskId, true)
  }

  async function removeEdgeDependency(fromTask: Task, toTask: Task) {
    if (s.busy.value || s.props.changing) return
    const fresh = s.props.index.tasks.get(toTask.id) ?? toTask
    if (!fresh.dependsOn.includes(fromTask.id)) { s.edgePopover.value = undefined; return }
    const { buildDetailsWithoutDependency } = await loadEdgeHit()
    s.busy.value = true
    s.error.value = ''
    try {
      await s.props.writeTask(fresh, { kind: 'details', value: buildDetailsWithoutDependency(fresh, fromTask.id) })
      s.edgePopover.value = undefined
      s.focusViewport()
    } catch (e) {
      s.error.value = message(e)
    } finally {
      s.busy.value = false
    }
  }

  async function pickEdge(event: MouseEvent) {
    if (marqueeSuppressClick) { marqueeSuppressClick = false; return }
    const el = s.camera.viewport.value
    if (!el || s.camera.wasDrag() || s.inline.value || s.busy.value) { await blank(event); return }
    const point = s.camera.clientToScene(event.clientX, event.clientY)
    if (!point) { await blank(event); return }
    const mod = await loadEdgeHit()
    const tolerance = Math.max(8, 10 / s.camera.zoom.value)
    const hit = mod.hitTestDependencyEdge(s.scene.value.links, point, tolerance)
    if (!hit) { await blank(event); return }
    event.stopPropagation()
    s.closeMenu()
    s.edgePopover.value = {
      fromKey: hit.link.from.topic.key,
      toKey: hit.link.to.topic.key,
      fromTask: hit.fromTask,
      toTask: hit.toTask,
      kind: hit.kind,
      style: hit.link.style as 'resolved' | 'pending',
      view: el.getBoundingClientRect(),
      clientX: event.clientX,
      clientY: event.clientY,
    }
  }

  function hoverEdge(event: PointerEvent) {
    if (event.pointerType === 'touch' || s.inline.value || s.dragged.value || s.marquee.value) {
      if (s.edgeHover.value) s.edgeHover.value = false
      return
    }
    const target = event.target as Element | null
    if (target?.closest('[data-mind-key],button,form,.edge-popover')) {
      if (s.edgeHover.value) s.edgeHover.value = false
      return
    }
    if (!edgeHitMod) {
      if (s.scene.value.links.some(link => link.style === 'resolved' || link.style === 'pending')) void loadEdgeHit()
      return
    }
    const point = s.camera.clientToScene(event.clientX, event.clientY)
    if (!point) { if (s.edgeHover.value) s.edgeHover.value = false; return }
    const hit = edgeHitMod.hitTestDependencyEdge(s.scene.value.links, point, Math.max(8, 10 / s.camera.zoom.value))
    s.edgeHover.value = Boolean(hit)
  }

  function getDragCtrl() {
    const tools = s.camera.dropTools()
    return tools && (dragCtrl ??= tools.createMindDragFromRefs(s.scene, s.base, s.camera.viewport, s.camera.visible,
      s.camera.faded, s.camera.poses, s.camera.zoom, s.camera as never, s.dragged, s.drop, s.dragPoint, s.promoteState, s.openedForDrag, move))
  }

  function startDrag(event: DragEvent, node: MindNode) {
    if (s.reviewing.value || !node.topic.task || !event.dataTransfer || s.busy.value || s.props.changing || s.inline.value) return
    const source = node.topic.key
    const branches = s.selectedKeys.value?.has(source) ? selectedRoots() : [node.topic.task]
    if (!branches.length) return
    s.hoveredTopic.value = undefined
    s.dragged.value = { source, branches, keys: new Set(branches.map(task => topicKey(task.id))) }
    void s.camera.prepareDrop()
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', source)
    s.camera.dropTools()?.hideNativeDragImage(event.dataTransfer)
  }

  function stopDrag(placing = false) {
    if (dragCtrl) { dragCtrl.stop(placing); return }
    if (!s.dragged.value) return
    s.dragged.value = s.dragPoint.value = s.drop.value = s.promoteState.value = undefined
    if (!placing) s.openedForDrag.value = undefined
  }

  function refreshDrop(point: Point) { getDragCtrl()?.refresh(point) }

  function handleBranchDrag(event: DragEvent) {
    const g = s.dragged.value
    if (!g) return
    const ctrl = getDragCtrl()
    if (ctrl) return ctrl.handle(event)
    event.preventDefault()
    void loadMindAct().then(m => m.runFallbackBranchDrag(event, g, s.base.value, s.drop, stopDrag, move))
  }

  function leaveCanvasDrag(event: DragEvent) {
    const ctrl = getDragCtrl()
    if (ctrl) return ctrl.leave(event)
    if (s.drop.value) void loadMindAct().then(m => m.runFallbackDragLeave(event, s.drop))
  }

  function openMove() {
    const roots = moveRoots(), task = roots.find(b => b.id === s.activeTask.value?.id) ?? roots[0]
    if (task) { s.closeMenu(); s.error.value = ''; s.chooser.value = { task, roots } }
  }

  const deletedTopic = () => { s.pendingDeletion.value = undefined; void nextTick(() => { if (!s.props.selected || !s.focusTopic(s.props.selected)) s.focusViewport() }) }
  const cancelDeletion = () => { s.pendingDeletion.value = undefined; s.scene.value.nodes.has(s.active.value) ? closeActions() : s.choose(s.scene.value.root.topic.key) }
  function menuEmit(event: 'locateInDiagram' | 'reviewBranch' | 'editProject', id: number) { s.closeMenu(); s.emit(event, id) }
  function menuMarks() {
    const el = s.camera.viewport.value?.querySelector(cardSelector(s.active.value))
    if (el) void openMarks(s.active.value, el)
  }
  function showDetails() { if (s.activeTask.value) { s.closeMenu(); s.emit('details', s.activeTask.value.id) } }
  async function inspectCard(id: number) { if (!s.inline.value || await commitInline()) s.emit('details', id) }

  function copyBranch(format: PlanFormat) {
    const roots = moveRoots()
    if (!roots.length) return
    s.closeMenu()
    void loadMindAct().then(m => m.runCopyBranch(s.base.value, roots, format, text => { s.notice.value = text }, e => { s.error.value = e }))
  }

  function cloneBranch() {
    const roots = moveRoots()
    if (!roots.length || s.reviewing.value || locked() || s.inline.value) return
    s.closeMenu()
    void loadMindAct().then(m => m.runCloneBranch(s.base.value, roots, s.props.pastePlan, text => { s.notice.value = text }, e => { s.error.value = e }))
  }

  function copyDeepLink() {
    const task = s.activeTask.value
    if (!task) return
    s.closeMenu()
    void import('./deepLinks.ts').then(async m => {
      const ok = await m.copyDeepLink(m.buildTaskDeepLink(task.id))
      s.notice.value = ok ? `已复制 weave://task/${task.id}` : `weave://task/${task.id}`
    })
  }

  let marqueeMod: typeof import('./canvasMarquee.ts') | undefined
  function beginMarquee(event: PointerEvent) {
    const el = s.camera.viewport.value
    if (!el || s.reviewing.value || s.inline.value || event.button !== 0 || !event.shiftKey) return
    if ((event.target as HTMLElement).closest('button,form,[data-mind-key],.mind-resize')) return
    event.preventDefault()
    const modReady = marqueeMod ? Promise.resolve(marqueeMod) : import('./canvasMarquee.ts').then(m => marqueeMod = m)
    const start = { x: event.clientX, y: event.clientY }
    let moved = false
    let lastClient = start
    const applyHits = (mod: typeof import('./canvasMarquee.ts'), current: Point) => {
      const rect = mod.normalizeMarqueeRect(start, current)
      const vpRect = el.getBoundingClientRect()
      const box = mod.clientRectToSceneBox(
        rect,
        { x: vpRect.left, y: vpRect.top },
        { left: el.scrollLeft, top: el.scrollTop },
        s.camera.origin.value,
        s.camera.zoom.value,
      )
      const hits = mod.findNodesInMarquee(s.scene.value, box)
      if (hits.length) {
        s.selectedKeys.value = new Set(hits)
        s.active.value = hits[0]
      } else {
        s.selectedKeys.value = undefined
      }
    }
    const update = (clientX: number, clientY: number) => {
      lastClient = { x: clientX, y: clientY }
      const x = Math.min(start.x, clientX), y = Math.min(start.y, clientY)
      const width = Math.abs(clientX - start.x), height = Math.abs(clientY - start.y)
      if (!moved && width + height <= 4) return
      moved = true
      const vpRect = el.getBoundingClientRect()
      s.marquee.value = {
        left: x - vpRect.left + el.scrollLeft,
        top: y - vpRect.top + el.scrollTop,
        width,
        height,
      }
      if (marqueeMod) applyHits(marqueeMod, lastClient)
    }
    const onMove = (e: PointerEvent) => { if (e.pointerId === event.pointerId) update(e.clientX, e.clientY) }
    const onEnd = (e: PointerEvent) => {
      if (e.pointerId !== event.pointerId) return
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
      s.marquee.value = undefined
      if (moved) {
        marqueeSuppressClick = true
        void modReady.then(mod => {
          applyHits(mod, lastClient)
          const first = s.selectedKeys.value && [...s.selectedKeys.value][0]
          if (first) s.choose(first, true, true)
        })
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
  }

  function pasteBranch(event: Event) {
    if (event.defaultPrevented || s.inline.value || s.openingInline.value || s.reviewing.value || s.busy.value || s.props.changing ||
        !s.camera.viewport.value?.contains(document.activeElement)) return
    const task = s.activeTask.value, pid = s.activeTopic.value?.projectId || s.props.projectId || 0
    if (event.type === 'paste' && task) {
      const images = Array.from((event as ClipboardEvent).clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'))
      if (images.length) { event.preventDefault(); s.emit('attachImages', task.id, images); return }
    }
    const text = readTextPaste(event)
    if (!text) return
    s.error.value = ''
    void s.props.pastePlan(text, pid, task?.id).catch(e => { s.error.value = message(e) })
  }

  const keyHost = {
    viewport: () => s.camera.viewport.value, scene: () => s.scene.value, base: () => s.base.value, display: () => s.display.value,
    layout: () => s.props.layout, reviewing: () => s.reviewing.value, branch: () => s.props.branch, inspecting: () => s.props.inspecting,
    active: () => s.active.value, setActive: (k: string) => { s.active.value = k },
    selectedKeys: () => s.selectedKeys.value, clearSelectedKeys: () => { s.selectedKeys.value = undefined },
    moveRoots, inline: () => s.inline.value, inlineEditor: () => inlineEditor,
    openingInline: () => s.openingInline.value, invalidateInlineOpening: s.invalidateInlineOpening,
    busy: () => s.busy.value, help: () => s.help.value,
    terminals: () => s.props.terminals, outlineProjections: () => s.props.outlineProjections,
    choose: s.choose, toggleSelected, toggleOverview, copyBranch, cloneBranch, showCompleted: (n: MindNode) => { void showCompleted(n) },
    openActions: (k: string, el: Element) => { void openActions(k, el) }, closeMenu: s.closeMenu, focusViewport: s.focusViewport,
    start: (a: 'before' | 'after' | 'child', k: string) => { void start(a, k) },
    rename: (task: Task) => { void rename(task) }, arrange, toggle: (k: string) => { void toggle(k) },
    toggleDone, openMarks: (k: string, el: Element) => { void openMarks(k, el) }, markTask, focusBranch,
    requestDelete: (task: Task) => { s.pendingDeletion.value = task; s.error.value = '' },
    selectNone: () => s.emit('select', null), toggleTerminals: () => s.emit('toggleTerminals'),
    toggleDependencyGraph: () => s.emit('toggleDependencyGraph'), returnToMap: () => s.emit('returnToMap'),
    openDetails: (id: number) => s.emit('details', id), toggleDetails: (id: number) => s.emit('toggleDetails', id),
  }

  return {
    state: s,
    getInlineEditor: () => inlineEditor,
    moveRoots, moveGraph,
    inherited: () => !!s.activeTask.value && inheritsCompletion(s.activeTask.value, s.props.index),
    canFoldCompleted: () => !!s.groupForTask(s.active.value),
    acceptKey: (event: KeyboardEvent) => handleMindKey(event, keyHost),
    openActions, openMarks, closeActions, closeHelp, closeOverview, toggleOverview,
    showCompleted, foldCompleted, toggle, start, rename, resumeInline, commitInline,
    selectNode, move, arrange, focusBranch, setStatus, toggleDone, markTask,
    beginResize, resizeCard, blank, pickEdge, hoverEdge, closeEdgePopover, jumpToEdgeTask, removeEdgeDependency, startDrag, stopDrag, refreshDrop, handleBranchDrag, leaveCanvasDrag,
    openMove, deletedTopic, cancelDeletion, menuEmit, menuMarks, showDetails, inspectCard, copyBranch, copyDeepLink, cloneBranch, beginMarquee, pasteBranch,
    leaveScope: () => { inlineEditor?.leave() },
    dispose: () => { inlineEditor?.dispose(); dragCtrl?.dispose() },
    beforeLeave: () => { stopDrag(); if (!s.inline.value) s.invalidateInlineOpening(); return commitInline() },
    wouldNestInItself,
  }
}

export type MindController = ReturnType<typeof createMindController>
