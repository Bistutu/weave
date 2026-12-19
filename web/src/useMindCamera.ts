import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import { intersects } from './layout'
import type { Box, Point } from './layout'
import { draftKey, visibleTopics } from './outline'
import type { FlowLink, MindNode, MindScene } from './outline'
import type { MotionStyle } from './preferences'
import type { CanvasPosition, CanvasPositions } from './canvasPositions'
import { traceLinks } from './canvasLinks'
import type { BranchDrop } from './canvasLinks'
import type { DragPromoteState } from './canvasDrop'
import type { InkInputs } from './canvasInk'
import type { TaskIndex } from './model'
import type { Ghost, PaintedLink } from './canvasMotion'
import type { createFoldViewport } from './foldViewport'
import type { createCanvasGestures } from './canvasGestures'
import type { MindInkRenderer, SelectedEdgeRef } from './mindInkRenderer'

const visibleRowStep = 320
export interface CameraFrame { left: number; top: number; width: number; height: number }
const taskOrder = (node: MindNode) => node.topic.task?.id ?? (node.topic.key === draftKey ? Number.MAX_SAFE_INTEGER : 0)

let gestureFactory: typeof createCanvasGestures | undefined
let loadingGestures: Promise<typeof createCanvasGestures | undefined> | undefined
let inkFactory: typeof import('./mindInkRenderer')['createMindInkRenderer'] | undefined
let loadingInk: Promise<typeof import('./mindInkRenderer')['createMindInkRenderer'] | undefined> | undefined

interface CameraInteractions {
  toolbars: () => (HTMLElement | undefined)[]
  inspecting: () => boolean
  dragSource: () => string | undefined
  hover: () => string | undefined
  navigate: () => void
  zoom: () => void
  dragPreview: () => { point: Point; drop?: BranchDrop; promote?: DragPromoteState } | undefined
  refreshDrop: (point: Point) => void
  index: () => TaskIndex
  cardFontSize: () => number
  selectedEdge?: () => SelectedEdgeRef | undefined
}

export function useMindCamera(scene: ComputedRef<MindScene>, selected: Ref<string>, editor: ComputedRef<string | undefined>,
  motion: () => MotionStyle, theme: () => 'light' | 'dark', scope: ComputedRef<string | null>, positions: CanvasPositions,
  controls: CameraInteractions) {
  const viewport = ref<HTMLElement>()
  const canvas = ref<HTMLCanvasElement>()
  const initialPosition = positions.get(scope.value)
  const zoom = ref(initialPosition?.zoom ?? 1)
  const hoverPulse = shallowRef<number>()
  const flowStart = shallowRef<number>()
  const pulseStart = computed(() => hoverPulse.value ?? flowStart.value)
  const camera = shallowRef<CameraFrame>({ left: 0, top: 0, width: 0, height: 0 })
  const poses = shallowRef<ReadonlyMap<string, Point>>()
  const faded = shallowRef<ReadonlyMap<string, number>>()
  const ghosts = shallowRef<Ghost[]>([])
  let zoomFocus: string | undefined
  const dragging = ref(false)
  const foldViewport = shallowRef<ReturnType<typeof createFoldViewport>>()
  const cameraWidth = computed(() => camera.value.width)
  const cameraHeight = computed(() => camera.value.height)
  const origin = computed(() => originFor(scene.value))
  const viewportX = computed(() => (camera.value.left - origin.value.x) / zoom.value)
  const viewportY = computed(() => (camera.value.top - origin.value.y) / zoom.value)
  const viewportWidth = computed(() => cameraWidth.value / zoom.value)
  const viewportHeight = computed(() => cameraHeight.value / zoom.value)
  const contentExtent = computed(() => ({
    width: scene.value.width * zoom.value + 2 * origin.value.x,
    height: scene.value.height * zoom.value + origin.value.y,
  }))
  const extent = computed(() => foldViewport.value?.extent.value ?? contentExtent.value)
  const bounds = computed<Box>(() => ({
    x: viewportX.value, y: viewportY.value, width: viewportWidth.value, height: viewportHeight.value,
  }))
  const visibleTop = computed(() => Math.floor((viewportY.value - 44) / visibleRowStep) * visibleRowStep)
  const traceKey = computed(() => controls.hover() ?? selected.value)
  const trace = computed(() => traceLinks(scene.value, traceKey.value))
  const canFlow = computed(() => Boolean(scene.value.nodes.get(selected.value)?.topic.task) &&
    (!controls.hover() || controls.hover() === selected.value) &&
    trace.value.links.length > 0 && motion() === 'expressive' && !dragging.value && !controls.dragSource())
  const inkInputs = computed<InkInputs>(() => [scene.value, origin.value, zoom.value, canvas.value])

  function originFor(target: MindScene): Point {
    const vw = cameraWidth.value
    const room = (vw - target.width * zoom.value) / 2
    const margin = Math.max(48, Math.min(96, vw * .12))
    const x = vw <= 0 ? 0 : Math.max(margin, target.columns.length > 2 ? room : Math.min(room, 95))
    return { x, y: Math.max(0, 84 * (1 - zoom.value), Math.min(54, (cameraHeight.value - target.height * zoom.value) * .35)) }
  }

  function focusedCardKey() {
    return document.activeElement?.closest('.mind-mark')?.querySelector<HTMLElement>('[data-mind-key]')?.dataset.mindKey
  }

  const visible = computed<MindNode[]>(previous => {
    const extended = {
      x: viewportX.value - 28, y: visibleTop.value, width: viewportWidth.value + 56,
      height: viewportHeight.value + 88 + visibleRowStep,
    }
    const live = poses.value
    const positioned = visibleTopics(scene.value, extended)
    const result = live ? positioned.filter(node => !live.has(node.topic.key)) : positioned
    if (live) for (const [key, point] of live) {
      const node = scene.value.nodes.get(key)
      if (!node?.width) continue
      const box = node.progress ? { ...node, x: extended.x, y: point.y, width: extended.width } : { ...node, ...point }
      if (intersects(box, extended)) result.push(node)
    }
    const key = editor.value ?? controls.dragSource() ?? zoomFocus ?? focusedCardKey()
    const interaction = scene.value.nodes.get(key ?? '')
    if (interaction && !result.includes(interaction)) result.push(interaction)
    result.sort((a, b) => a.topic.projectId - b.topic.projectId || taskOrder(a) - taskOrder(b))
    if (previous?.length === result.length && result.every((node, index) => node === previous[index])) return previous
    return result
  })

  let observer: ResizeObserver | undefined
  let frame = 0
  let zoomRevision = 0
  let zoomRequest: { value: number; point: Point } | undefined
  let positionTimer = 0
  let pendingPosition: CanvasPosition | undefined
  let gestures: ReturnType<typeof createCanvasGestures> | undefined
  let inkRenderer: MindInkRenderer | undefined
  let mounted = false

  function schedule() { if (!frame) frame = requestAnimationFrame(renderFrame) }

  function initInk(factory: typeof import('./mindInkRenderer')['createMindInkRenderer']) {
    if (inkRenderer) return inkRenderer
    inkRenderer = factory({
      viewport, canvas, scene, selected, editor, motion, theme, scope, camera, bounds, visible, origin, extent, zoom, dragging,
      poses, faded, ghosts, trace, traceKey, canFlow, hoverPulse, flowStart,
      toolbars: controls.toolbars, originFor, readCamera, schedule, scrolled, setZoom, focusedCardKey,
      clearZoomFocus: () => { zoomFocus = undefined },
      resetFold: () => { foldViewport.value?.reset() },
      cancelQueuedZoom, getZoomRevision: () => zoomRevision, coordinates,
      dragSource: controls.dragSource, hover: controls.hover, dragPreview: controls.dragPreview,
      refreshDrop: controls.refreshDrop, index: controls.index, cardFontSize: controls.cardFontSize,
      selectedEdge: () => controls.selectedEdge?.(),
    })
    if (mounted) {
      inkRenderer.watchDpr()
      void inkRenderer.prepareMotion()
    }
    return inkRenderer
  }

  function loadInkRenderer() {
    if (inkRenderer) return Promise.resolve(inkRenderer)
    if (inkFactory) return Promise.resolve(initInk(inkFactory))
    return (loadingInk ??= import('./mindInkRenderer').then(m => inkFactory = m.createMindInkRenderer, () => {
      loadingInk = undefined
      return undefined
    })).then(f => {
      if (!f || !mounted) return undefined
      const r = initInk(f)
      schedule()
      return r
    })
  }

  function prepareFold() {
    const moving = inkRenderer ? inkRenderer.prepareMotion() : loadInkRenderer().then(r => r?.prepareMotion())
    if (foldViewport.value) return moving
    return Promise.all([moving, import('./foldViewport').then(module => {
      if (viewport.value) foldViewport.value ??= module.createFoldViewport(scene, camera, zoom, origin, contentExtent)
    }, () => undefined)])
  }

  function prepareDrop() {
    return inkRenderer ? inkRenderer.prepareDrop() : loadInkRenderer().then(r => r?.prepareDrop())
  }

  function initGestures(factory: typeof createCanvasGestures) {
    return gestures ??= factory({
      viewport, zoom, dragging, camera, origin, extent, scope,
      readCamera, focusedCardKey,
      setZoomFocus: key => { zoomFocus = key },
      onFoldZoomTo: offset => foldViewport.value?.zoomTo(offset),
      scrolled, schedule, navigate: controls.navigate, queueZoom,
    })
  }

  function loadGestures() {
    if (gestures) return Promise.resolve(gestures)
    if (gestureFactory) return Promise.resolve(initGestures(gestureFactory))
    return (loadingGestures ??= import('./canvasGestures').then(m => gestureFactory = m.createCanvasGestures, () => {
      loadingGestures = undefined
      return undefined
    })).then(f => f && initGestures(f))
  }

  function paintFrame(time: number, zooming = false) {
    frame = 0
    if (!inkRenderer) { void loadInkRenderer(); return }
    inkRenderer.paint(time, zooming, inkInputs.value)
  }

  function renderFrame(time: number) {
    const req = zoomRequest; zoomRequest = undefined
    const view = viewport.value
    if (!req || !view || req.value === zoom.value) { paintFrame(time); return }
    const rect = view.getBoundingClientRect()
    controls.zoom()
    void loadGestures().then(g => g?.applyZoom(req.value, { x: req.point.x - rect.left, y: req.point.y - rect.top }))
      .then(applied => paintFrame(time, Boolean(applied)))
  }

  function readCamera() {
    const el = viewport.value
    if (!el) return
    const current = camera.value
    const { scrollLeft: left, scrollTop: top, clientWidth: width, clientHeight: height } = el
    if (left !== current.left || top !== current.top || width !== current.width || height !== current.height) {
      camera.value = { left, top, width, height }
      foldViewport.value?.sync(current)
      return true
    }
  }

  const capturePosition = (): CanvasPosition | undefined =>
    viewport.value && { left: Math.max(0, viewport.value.scrollLeft), top: Math.max(0, viewport.value.scrollTop), zoom: zoom.value }
  const rememberPosition = (key: string | null) => {
    const p = key !== null && !editor.value && !pendingPosition && capturePosition()
    if (p) positions.remember(key!, p)
  }
  const checkpointPosition = () => { clearTimeout(positionTimer); rememberPosition(scope.value) }

  function scrolled() {
    inkRenderer?.onScrolled()
    schedule()
    clearTimeout(positionTimer)
    if (scope.value !== null) positionTimer = setTimeout(checkpointPosition, 200)
  }

  function restorePosition(position: CanvasPosition) {
    pendingPosition = position
    foldViewport.value?.reset()
    zoom.value = position.zoom
    void nextTick(() => {
      if (pendingPosition !== position) return
      pendingPosition = undefined
      viewport.value?.scrollTo(position.left, position.top)
      readCamera()
      schedule()
    })
  }

  watch(scope, (key, previous) => {
    cancelQueuedZoom()
    zoomFocus = undefined
    clearTimeout(positionTimer)
    rememberPosition(previous)
    foldViewport.value?.reset()
    const position = positions.get(key)
    if (position) restorePosition(position)
    else pendingPosition = undefined
  })

  function movingLinks(links: FlowLink[], data = scene.value): PaintedLink[] {
    return inkRenderer ? inkRenderer.movingLinks(links, data) : links
  }

  function coordinates(node: MindNode) { return poses.value?.get(node.topic.key) ?? node }
  const cardBox = (node: MindNode) => inkRenderer?.cardBox(node) ?? node
  const reveal = (key: string, selector?: string, center = false, anchored = false) =>
    loadInkRenderer().then(r => r?.reveal(key, selector, center, anchored))

  const cancelQueuedZoom = () => (zoomRequest = undefined, ++zoomRevision)
  const setZoom = (value: number) => {
    cancelQueuedZoom()
    return loadGestures().then(g => g?.applyZoom(g.clampRoundedZoom(value)))
  }
  const fit = () => loadInkRenderer().then(r => r?.fit())
  function queueZoom(delta: number, x: number, y: number) {
    if (!delta || !Number.isFinite(delta) || !gestures) return
    zoomRevision++
    const cur = zoomRequest?.value ?? zoom.value, value = gestures.nextZoomValue(cur, delta)
    if (value !== cur) { controls.navigate(); zoomRequest = { value, point: { x, y } }; schedule() }
  }
  function wheel(event: WheelEvent) {
    if (gestures) { gestures.wheel(event); return }
    if (event.ctrlKey || event.metaKey) event.preventDefault()
    void loadGestures().then(g => g?.wheel(event))
  }
  function magnification(event: Event) {
    if (gestures) gestures.magnification(event)
    else void loadGestures().then(g => g?.magnification(event))
  }
  function begin(event: PointerEvent) { gestures?.begin(event) }
  function pan(event: PointerEvent) { gestures?.pan(event) }
  function finish() { gestures?.finish() }
  function wasDrag() { return gestures?.wasDrag() ?? false }

  function holdPosition(from: string, key = from) {
    const node = scene.value.nodes.get(from)
    if (!node || !viewport.value) return
    readCamera()
    foldViewport.value?.hold(key, coordinates(node), origin.value, node.height)
  }

  function clientToScene(clientX: number, clientY: number): Point | undefined {
    const el = viewport.value
    if (!el) return undefined
    const rect = el.getBoundingClientRect()
    return {
      x: (clientX - rect.left + el.scrollLeft - origin.value.x) / zoom.value,
      y: (clientY - rect.top + el.scrollTop - origin.value.y) / zoom.value,
    }
  }

  function lodHitTest(clientX: number, clientY: number) {
    return inkRenderer?.lodHitTest(clientX, clientY)
  }

  watch(scene, (next, previous) => {
    if (pendingPosition || !viewport.value || !foldViewport.value || foldViewport.value.holding()) return
    if (previous.root.topic.key !== next.root.topic.key) return
    if ((next.foldedTasks?.size ?? 0) <= (previous.foldedTasks?.size ?? 0)) return
    readCamera()
    foldViewport.value.hold(previous.root.topic.key, previous.root, originFor(previous))
  })
  watch(scene, (next, previous) => {
    if (pendingPosition) { inkRenderer?.finishMotion(); return }
    const sameRoot = previous.root.topic.key === next.root.topic.key, held = foldViewport.value?.commit(viewport.value)
    if (inkRenderer) inkRenderer.onSceneChanged(previous, next, held, sameRoot)
    else if (held) readCamera()
    if (!sameRoot) void reveal(next.root.topic.key, undefined, true)
    schedule()
  }, { flush: 'post' })
  watch(theme, () => {
    inkRenderer?.invalidateTheme()
    schedule()
  }, { flush: 'post' })
  watch(motion, () => {
    if (inkRenderer) inkRenderer.onMotionChanged()
    else schedule()
  })
  watch([selected, controls.hover, canFlow], ([sel, hovered], [prevSel, previous]) => {
    if (inkRenderer) inkRenderer.onSelectionOrHover(sel, hovered, prevSel, previous)
    else schedule()
  }, { flush: 'post' })
  watch(controls.dragPreview, schedule, { flush: 'post' })
  if (controls.selectedEdge) watch(controls.selectedEdge, schedule, { flush: 'post' })

  let cameraEvents: AbortController | undefined
  onMounted(async () => {
    mounted = true
    const el = viewport.value
    if (!el) return
    void loadInkRenderer()
    void loadGestures()
    readCamera()
    observer = new ResizeObserver(() => {
      schedule()
      if (editor.value && document.activeElement?.hasAttribute('data-topic-editor')) void reveal(editor.value)
      else if (controls.inspecting()) void reveal(selected.value)
    })
    observer.observe(el)
    const { signal } = cameraEvents = new AbortController()
    const on = (t: EventTarget, ev: string, fn: EventListener, passive?: boolean) => t.addEventListener(ev, fn, { signal, ...(passive !== undefined && { passive }) })
    on(el, 'wheel', wheel as EventListener, false)
    on(el, 'scroll', scrolled, true)
    on(el, 'pointerdown', begin as EventListener)
    on(el, 'pointermove', pan as EventListener)
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) on(el, name, finish)
    on(window, 'parallel:canvas-zoom', magnification)
    for (const name of ['blur', 'pagehide', 'parallel:checkpoint']) on(window, name, checkpointPosition)
    on(document, 'visibilitychange', () => { if (document.hidden) checkpointPosition() })
    if (initialPosition) restorePosition(initialPosition)
    else await reveal(scene.value.nodes.has(selected.value) ? selected.value : scene.value.root.topic.key, undefined, true)
  })
  onBeforeUnmount(() => {
    mounted = false
    checkpointPosition()
    pendingPosition = undefined
    cancelQueuedZoom()
    observer?.disconnect()
    cameraEvents?.abort()
    inkRenderer?.dispose()
    cancelAnimationFrame(frame)
  })
  return {
    viewport, canvas, visible, viewportX, viewportY, viewportWidth, bounds, dragging, zoom, origin, extent, poses, ghosts, faded,
    pulseStart, flowing: computed(() => flowStart.value !== undefined), coordinates, cardBox, schedule, movingLinks,
    ghostLayer: () => inkRenderer?.ghostLayer(),
    tracedNodes: computed(() => trace.value.nodes),
    playLinks: () => inkRenderer?.playLinks(),
    celebrateTopic: (key: string) => {
      if (inkRenderer) inkRenderer.celebrateTopic(key)
      else void loadInkRenderer().then(r => r?.celebrateTopic(key))
    },
    prepareDrop, dropTools: () => inkRenderer?.dropTools(),
    frame: camera, panTo: (left: number, top: number) => {
      controls.navigate()
      viewport.value?.scrollTo(left, top)
    },
    reveal, fit, setZoom, wasDrag, capturePosition, restorePosition, holdPosition, prepareFold, lodHitTest, clientToScene,
  }
}
