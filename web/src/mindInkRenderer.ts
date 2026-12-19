import { nextTick } from 'vue'
import type { ComputedRef, Ref, ShallowRef } from 'vue'
import { canvasTopInset } from './layout'
import type { Box, Point } from './layout'
import { inlineTopicWidth } from './outline'
import type { FlowLink, LineStyle, MindNode, MindScene } from './outline'
import type { TaskIndex } from './model'
import type { MotionStyle } from './preferences'
import { pendingLinkDash } from './canvasLinks'
import type { BranchDrop } from './canvasLinks'
import type { DragPromoteState } from './canvasDrop'
import { appendInkArrow, clipInkArea, denseInkArea, linkInView, linkTipOffset, openInkSurface, releaseInkSurface, retainedInkArea, sparseInkArea } from './canvasInk'
import type { InkInputs, InkRaster } from './canvasInk'
import type { LodPalette } from './canvasLod'
import type { Ghost, PaintedLink, RunningCanvasMotion } from './canvasMotion'
import type { CameraFrame } from './useMindCamera'

export interface SelectedEdgeRef {
  fromKey: string
  toKey: string
}

const motionLimit = 240
const pulseDwell = 600
const pulseInterval = 6000
const layoutDurations = { expressive: 320, quiet: 160, reduced: 0 }

let animator: typeof import('./canvasMotion.vue') | undefined
let loadingMotion: Promise<void> | undefined
let dropTools: typeof import('./canvasDrop') | undefined
let loadingDrop: Promise<void> | undefined

export interface InkRendererHost {
  viewport: Ref<HTMLElement | undefined>
  canvas: Ref<HTMLCanvasElement | undefined>
  scene: ComputedRef<MindScene>
  selected: Ref<string>
  editor: ComputedRef<string | undefined>
  motion: () => MotionStyle
  theme: () => 'light' | 'dark'
  scope: ComputedRef<string | null>
  camera: ShallowRef<CameraFrame>
  bounds: ComputedRef<Box>
  visible: ComputedRef<MindNode[]>
  origin: ComputedRef<Point>
  extent: ComputedRef<{ width: number; height: number }>
  zoom: Ref<number>
  dragging: Ref<boolean>
  poses: ShallowRef<ReadonlyMap<string, Point> | undefined>
  faded: ShallowRef<ReadonlyMap<string, number> | undefined>
  ghosts: ShallowRef<Ghost[]>
  trace: ComputedRef<{ nodes: Set<string>; links: FlowLink[] }>
  traceKey: ComputedRef<string>
  canFlow: ComputedRef<boolean>
  hoverPulse: ShallowRef<number | undefined>
  flowStart: ShallowRef<number | undefined>
  toolbars: () => (HTMLElement | undefined)[]
  originFor: (target: MindScene) => Point
  readCamera: () => boolean | undefined
  schedule: () => void
  scrolled: () => void
  setZoom: (value: number) => Promise<unknown>
  focusedCardKey: () => string | undefined
  clearZoomFocus: () => void
  resetFold: () => void
  cancelQueuedZoom: () => number
  getZoomRevision: () => number
  coordinates: (node: MindNode) => Point
  dragSource: () => string | undefined
  hover: () => string | undefined
  dragPreview: () => { point: Point; drop?: BranchDrop; promote?: DragPromoteState } | undefined
  refreshDrop: (point: Point) => void
  index: () => TaskIndex
  cardFontSize: () => number
  selectedEdge: () => SelectedEdgeRef | undefined
}

export function createMindInkRenderer(host: InkRendererHost) {
  let retainedInk: (InkRaster & { area: CameraFrame; highlight?: { nodes: Set<string>; links: FlowLink[] }; density: number; lodKey?: string; edgeKey?: string }) | undefined
  let denseInk: typeof import('./canvasDenseInk') | undefined
  let requestedDenseInk = false
  let lodMod: typeof import('./canvasLod') | undefined
  let loadingLod = false
  let lodPalette: LodPalette | undefined
  let inkColors: Record<string, string> | undefined
  let dprMedia: MediaQueryList | undefined
  let dprCleanup: (() => void) | undefined
  let transition: RunningCanvasMotion | undefined
  let pulseTimer = 0
  let lastPulse = -Infinity

  function prepareMotion() {
    if (host.motion() === 'reduced' || animator) return
    return loadingMotion ??= import('./canvasMotion.vue').then(module => { animator = module },
      () => { loadingMotion = undefined })
  }

  function prepareDrop() {
    dropTools?.resetDragPan()
    if (dropTools) return
    return loadingDrop ??= import('./canvasDrop').then(module => {
      dropTools = module
      const preview = host.dragPreview()
      if (preview) host.refreshDrop(preview.point)
      if (host.viewport.value) host.schedule()
    }, () => { loadingDrop = undefined })
  }

  function finishMotion() {
    transition = undefined
    host.poses.value = undefined
    host.faded.value = undefined
    host.ghosts.value = []
  }

  function advanceMotion(time: number) {
    if (transition && animator) animator.advanceSceneMotion(transition, host.scene.value, time, host.poses, host.faded, host.ghosts, finishMotion, host.schedule)
  }

  function alignArrival(node: MindNode, scrolledBefore: boolean) {
    if (animator && transition && host.poses.value &&
      animator.alignMotionArrival(transition, host.scene.value, host.poses.value, node, host.bounds.value, scrolledBefore)) {
      advanceMotion(performance.now())
    }
  }

  function cardBox(node: MindNode) {
    if (node.topic.key !== host.editor.value || node.width >= inlineTopicWidth) return node
    const { columns, gap } = host.scene.value
    const right = (columns[node.rank + 1]?.left ??
      (Math.max(host.extent.value.width, host.camera.value.width) - host.origin.value.x) / host.zoom.value) - 8
    const x = Math.max(0, node.x - gap + 8, Math.min(node.x, right - inlineTopicWidth))
    return { x, width: Math.min(inlineTopicWidth, right - x) }
  }

  async function reveal(key: string, selector?: string, center = false, anchored = false) {
    await nextTick()
    const el = host.viewport.value
    const node = host.scene.value.nodes.get(key)
    if (!el || !node) return
    if (anchored) {
      const target = selector ? el.querySelector<HTMLElement>(selector) : null
      if (target) { target.focus({ preventScroll: true }); return target }
      if (selector) el.focus({ preventScroll: true })
      return
    }
    host.readCamera()
    const padding = 20
    const before = host.camera.value, { width: vw, height: vh } = before, scale = host.zoom.value, box = cardBox(node)
    const x = box.x * scale + host.origin.value.x, y = node.y * scale + host.origin.value.y, w = box.width * scale, h = node.height * scale
    const maxLeft = el.scrollWidth - vw
    let { left, top } = before
    if (center && node.rank < 0) left = Math.min(host.origin.value.x, maxLeft / 2)
    else if (center || (!node.progress && (x < left + padding || x + w > left + vw - padding))) left = w + 2 * padding > vw ? x - padding : x + (w - vw) / 2
    if (center || y < top + padding || y + h > top + vh - padding) top = y + (h - vh) / 2
    left = Math.max(0, Math.min(left, maxLeft))
    if (w) {
      const view = el.getBoundingClientRect(), card = { x: view.left + x - left, width: w }
      top = Math.min(top, y - Math.max(...host.toolbars().map(tb => canvasTopInset(card, tb?.getBoundingClientRect(), padding, view.top))))
    }
    top = Math.max(0, Math.min(top, el.scrollHeight - vh))
    if (left !== before.left || top !== before.top) {
      el.scrollTo(left, top)
      host.readCamera()
    }
    host.schedule()
    if (selector) {
      alignArrival(node, before !== host.camera.value)
      await nextTick()
      const target = el.querySelector<HTMLElement>(selector)
      target?.focus({ preventScroll: true })
      return target
    }
  }

  async function fit() {
    const el = host.viewport.value
    if (!el) return
    const before = host.scope.value, rev = host.cancelQueuedZoom(), tools = await import('./canvasFit').catch(() => undefined)
    if (!tools || rev !== host.getZoomRevision() || host.viewport.value !== el || host.scope.value !== before) return
    host.clearZoomFocus(); host.resetFold()
    await tools.fitViewport(el, {
      scene: host.scene, selected: host.selected, editor: host.editor, zoom: host.zoom,
      setZoom: host.setZoom, reveal, readCamera: host.readCamera, scrolled: host.scrolled,
    }, host.focusedCardKey())
  }

  function clearLinkPulse() {
    clearTimeout(pulseTimer)
    host.hoverPulse.value = host.flowStart.value = undefined
  }

  function playLinks() {
    if (!animator) return
    lastPulse = animator.tryPulseLinks(
      Boolean(host.viewport.value && !document.hidden && !host.dragging.value && !host.dragSource() && host.motion() === 'expressive' && host.trace.value.links.length),
      performance.now(), lastPulse, pulseInterval, host.hoverPulse, host.schedule,
    )
  }

  function celebrateTopic(key: string) {
    if (host.motion() !== 'expressive') return
    if (animator) animator.celebrateCard(host.viewport.value, key)
    else void prepareMotion()?.then(() => animator?.celebrateCard(host.viewport.value, key))
  }

  function onSceneChanged(previous: MindScene, next: MindScene, held: { frame: { left: number; top: number }; origin: Point } | undefined, sameRoot: boolean) {
    const duration = host.scope.value || next.layout !== previous.layout ? layoutDurations[host.motion()] : 0
    const widthChanged = previous.layout === next.layout && previous.cardWidth !== next.cardWidth
    if (animator) {
      animator.runSceneMotion(previous, next, held, sameRoot, widthChanged, duration, host.viewport.value, {
        camera: host.camera, bounds: host.bounds, zoom: host.zoom, poses: host.poses, faded: host.faded, ghosts: host.ghosts,
        originFor: host.originFor, readCamera: host.readCamera, clearLinkPulse, finishMotion,
        transition: () => transition, setTransition: t => { transition = t },
      }, motionLimit, linkInView)
    } else { finishMotion(); if (held) host.readCamera() }
  }

  function onMotionChanged() {
    void prepareMotion()
    finishMotion()
    clearLinkPulse()
    host.schedule()
  }

  function onSelectionOrHover(sel: string, hovered: string | undefined, prevSel: string, previous: string | undefined) {
    if (hovered && hovered === previous && sel === prevSel && !host.canFlow.value) return
    if (hovered !== previous) {
      clearTimeout(pulseTimer)
      host.hoverPulse.value = undefined
      if (hovered) {
        host.flowStart.value = undefined
        if (host.motion() === 'expressive') pulseTimer = setTimeout(playLinks, pulseDwell)
      }
    }
    if (sel !== prevSel) {
      clearLinkPulse()
      if (host.canFlow.value && !document.hidden && !transition && animator) lastPulse = host.flowStart.value = performance.now()
    }
    host.schedule()
  }

  function prepareLod() {
    if (lodMod || loadingLod) return
    loadingLod = true
    void import('./canvasLod').then(module => {
      lodMod = module
      loadingLod = false
      if (host.viewport.value && host.zoom.value < .55) { retainedInk = undefined; host.schedule() }
    }, () => { loadingLod = false })
  }

  function prepareDenseInk() {
    if (requestedDenseInk) return
    requestedDenseInk = true
    void import('./canvasDenseInk').then(module => { denseInk = module }, () => undefined)
  }

  function watchDpr() {
    dprCleanup?.()
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const dpr = window.devicePixelRatio || 1
    dprMedia = window.matchMedia(`(resolution: ${dpr}dppx)`)
    const onChange = () => {
      retainedInk = undefined
      host.schedule()
      watchDpr()
    }
    dprMedia.addEventListener?.('change', onChange, { once: true })
    dprCleanup = () => dprMedia?.removeEventListener?.('change', onChange)
  }

  function markReady(el: HTMLElement) {
    if (el.dataset.ready) return
    el.dataset.ready = 'true'
    performance.mark('parallel-mind-ready')
  }

  function movingLinks(links: FlowLink[], data = host.scene.value): PaintedLink[] {
    return host.poses.value && animator ? animator.movingLinks(links, data, host.poses.value, host.faded.value) : links
  }

  function tracedLinks(links: FlowLink[], key: string, data = host.scene.value): PaintedLink[] {
    return movingLinks(links, data).map(link => ({
      ...link,
      opacity: (link.opacity ?? 1) * (link.from.topic.key === key || link.to.topic.key === key ? .94 : .56),
    }))
  }

  function linkPaths(links: PaintedLink[], box: Box) {
    const groups = new Map<string, { style: LineStyle; opacity: number; path: Path2D; tips: Path2D }>()
    for (const link of links) {
      const points = link.points
      if (!linkInView(points, box)) continue
      const opacity = link.opacity === undefined ? 1 : Math.round(link.opacity * 16) / 16
      if (!opacity) continue
      const key = opacity === 1 ? link.style : link.style + opacity
      const start = points[0]
      const end = points.at(-1)!
      let group = groups.get(key)
      if (!group) {
        group = { style: link.style, opacity, path: new Path2D(), tips: new Path2D() }
        groups.set(key, group)
      }
      const { path, tips } = group
      path.moveTo(start.x, start.y)
      for (let i = 1; i < points.length - 1; i++) {
        const a = points[i - 1], c = points[i], b = points[i + 1]
        path.arcTo(c.x, c.y, b.x, b.y, Math.min(10, (Math.abs(c.x - a.x) + Math.abs(c.y - a.y)) / 2, (Math.abs(b.x - c.x) + Math.abs(b.y - c.y)) / 2))
      }
      const prev = points.at(-2)
      const tip = linkTipOffset(end, prev)
      path.lineTo(tip.x, tip.y)
      appendInkArrow(tips, end, prev)
    }
    return groups
  }

  const inkColor = (key: string) => (inkColors ??= {})[key] ||= getComputedStyle(host.viewport.value!).getPropertyValue('--ui-ink-' + key).trim()

  function paintLinkGroup(ctx: CanvasRenderingContext2D, style: LineStyle, path: Path2D, tips: Path2D, emphasized = false, weight = 1.15) {
    ctx.strokeStyle = ctx.fillStyle = inkColor(style + (emphasized ? '-active' : ''))
    ctx.lineWidth = weight
    ctx.setLineDash(style === 'pending' ? pendingLinkDash : [])
    ctx.stroke(path)
    ctx.fill(tips)
  }

  function paintLinkPaths(ctx: CanvasRenderingContext2D, groups: ReturnType<typeof linkPaths>, emphasized = false, weightOverride?: number) {
    if (!groups.size) return
    const layerOpacity = ctx.globalAlpha
    for (const { style, opacity, path, tips } of groups.values()) {
      ctx.globalAlpha = layerOpacity * opacity
      paintLinkGroup(ctx, style, path, tips, emphasized, weightOverride ?? (emphasized ? (opacity < .75 ? 1.25 : 1.45) : 1.15))
    }
    ctx.globalAlpha = layerOpacity
    ctx.setLineDash([])
  }

  function onScrolled() {
    if (!requestedDenseInk && retainedInk?.inputs[0] === host.scene.value && host.scene.value.links.length > motionLimit) {
      prepareDenseInk()
    }
  }

  function invalidateTheme() {
    inkColors = lodPalette = retainedInk = undefined
  }

  function lodHitTest(clientX: number, clientY: number) {
    const el = host.viewport.value
    if (!el || !lodMod) return undefined
    const rect = el.getBoundingClientRect()
    const point = {
      x: (clientX - rect.left + el.scrollLeft - host.origin.value.x) / host.zoom.value,
      y: (clientY - rect.top + el.scrollTop - host.origin.value.y) / host.zoom.value,
    }
    return lodMod.hitTestLodNode(host.scene.value, point)
  }

  function paint(time: number, zooming = false, inputs: InkInputs = [host.scene.value, host.origin.value, host.zoom.value, host.canvas.value]) {
    const el = host.viewport.value, surface = host.canvas.value, preview = host.dragPreview()
    if (el && preview && dropTools) {
      if (dropTools.stepDragPan(el, preview.point, time)) host.schedule()
    } else dropTools?.resetDragPan()
    const moved = (!zooming || preview) && host.readCamera()
    const view = host.camera.value, { width, height, left, top } = view
    if (!el || !surface || !width || !height) return
    const movingLayout = Boolean(transition)
    advanceMotion(time)
    if (preview && dropTools && (moved || movingLayout)) {
      void nextTick(() => host.refreshDrop(preview.point))
    }

    const [data, offset, magnification] = inputs
    const lodActive = magnification < .55 && !host.editor.value
    if (lodActive && !lodMod) prepareLod()
    if (!data.links.length && !lodActive && !transition && !preview) {
      retainedInk = undefined
      host.hoverPulse.value = host.flowStart.value = undefined
      dropTools?.releaseInkOverlay(surface)
      releaseInkSurface(surface)
      markReady(el)
      return
    }

    const density = Math.min(2, devicePixelRatio || 1)
    const traceState = host.trace.value
    const tracedBranch = traceState.links.length ? traceState : undefined
    const selectedEdge = host.selectedEdge()
    const edgeKey = selectedEdge ? `${selectedEdge.fromKey}->${selectedEdge.toKey}` : undefined
    const start = host.hoverPulse.value
    const streamActive = host.flowStart.value !== undefined && host.canFlow.value && !document.hidden && !transition && Boolean(tracedBranch) && Boolean(animator)
    if (!streamActive && host.flowStart.value !== undefined) host.flowStart.value = undefined
    const moving = start !== undefined || preview || streamActive
    const dense = data.links.length > motionLimit
    const stable = !transition
    const cues = dense && stable && Boolean(preview || tracedBranch && (moving || host.hover()))
    if (cues && moving && !dropTools) void prepareDrop()
    const front = dropTools?.openInkOverlay(surface, view, offset, magnification, density, cues)
    const highlight = front ? undefined : tracedBranch
    const lodKey = lodActive ? `${host.selected.value}:${host.cardFontSize()}:${Boolean(lodMod)}` : undefined
    const retain = stable && (front || !moving)
    const cached = retainedInk
    const reusable = retain && cached?.density === density && cached.highlight === highlight && cached.lodKey === lodKey && cached.edgeKey === edgeKey
    if (zooming && !front && dense && reusable && denseInk?.reuseZoomInk(cached, inputs, view)) {
      host.schedule()
      return
    }

    const covers = cached && cached.area.left <= left && cached.area.left + cached.area.width >= left + width &&
      cached.area.top <= top && cached.area.top + cached.area.height >= top + height
    const reused = reusable && covers && cached.inputs === inputs
    let ctx = front
    let traceClip: Box | undefined
    if (!reused) {
      if (dense && cached?.inputs[0] === data && (!covers || cached.inputs[2] !== magnification)) prepareDenseInk()
      const area = retain && (!zooming || dense)
        ? retainedInkArea(view, el.scrollWidth, el.scrollHeight, density) : view
      const raster = lodActive
        ? clipInkArea(area, offset, magnification, { left: 0, top: 0, right: data.width, bottom: data.height })
        : !retain ? area : dense ? denseInkArea(area, data, offset, magnification)
        : sparseInkArea(area, data.links, offset, magnification)
      if (!raster) {
        releaseInkSurface(surface)
        markReady(el)
      } else {
        const box = area === view ? host.bounds.value : {
          x: (area.left - offset.x) / magnification, y: (area.top - offset.y) / magnification,
          width: area.width / magnification, height: area.height / magnification,
        }
        const base = openInkSurface(surface, raster, offset, magnification, density)
        if (!base) return
        if (transition && animator && host.poses.value) {
          animator.paintLeavingLinks(base, transition, box, data, host.poses.value, host.faded.value, host.ghosts.value,
            (links, clip) => paintLinkPaths(base, linkPaths(links, clip)))
        }
        if (dense && denseInk && !transition?.links) {
          denseInk.paintDenseInk(base, data.links, box, Boolean(retain && cached?.inputs[0] !== data), paintLinkGroup)
        } else paintLinkPaths(base, linkPaths(movingLinks(transition?.links ?? data.links, data), box))
        if (lodActive && lodMod) {
          lodPalette ??= lodMod.readLodPalette(el)
          lodMod.paintLodNodes(base, data, box, host.index(), lodPalette, {
            zoom: magnification, density, cardFontSize: host.cardFontSize(),
            activeKey: host.selected.value, tracedNodes: traceState.nodes,
          })
        }
        ctx ??= base
        if (!front && area !== view) traceClip = box
      }
      retainedInk = retain ? { area, raster, inputs, highlight, density, lodKey, edgeKey } : undefined
    }
    if (!ctx) return
    const clip = traceClip ?? host.bounds.value
    const traced = linkPaths(tracedLinks(traceState.links, host.traceKey.value, data), clip)
    paintLinkPaths(ctx, traced, true)
    if (selectedEdge) {
      const picked = data.links.filter(l => l.from.topic.key === selectedEdge.fromKey && l.to.topic.key === selectedEdge.toKey)
      if (picked.length) paintLinkPaths(ctx, linkPaths(movingLinks(picked, data), clip), true, 2.2)
    }
    ctx.globalAlpha = 1
    animator?.paintMotionEffects(ctx, traced, start, streamActive ? host.flowStart.value : undefined, host.visible.value, traceState.nodes,
      host.coordinates, host.bounds.value, time, inkColor('pulse') || undefined, Boolean(front),
      () => { host.hoverPulse.value = undefined }, () => { host.flowStart.value = undefined }, host.schedule)
    if (preview) dropTools?.paintDragAt(ctx, el, offset, magnification, data, host.dragSource(), preview, host.coordinates, host.theme() === 'dark')
    markReady(el)
  }

  function dispose() {
    clearLinkPulse()
    dprCleanup?.()
    dprCleanup = undefined
    dropTools?.releaseInkOverlay(host.canvas.value)
  }

  return {
    paint, movingLinks, watchDpr, onScrolled, invalidateTheme, lodHitTest, dispose,
    prepareMotion, prepareDrop, finishMotion, cardBox, reveal, fit, playLinks, celebrateTopic,
    onSceneChanged, onMotionChanged, onSelectionOrHover,
    ghostLayer: () => animator?.default,
    dropTools: () => dropTools,
  }
}

export type MindInkRenderer = ReturnType<typeof createMindInkRenderer>
