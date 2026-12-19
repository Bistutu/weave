<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, onUnmounted, reactive, ref, shallowRef, watch } from 'vue'
import Icon from './Icon.vue'
import MindMap from './MindMap.vue'
import { workspaceViews } from './workspaceViews'
import type { MainWorkspaceView } from './workspaceViews'
import { launchWorkspace, recallWorkspace, rememberWorkspace } from './workspaceSession'
import { useWorkspacePreferences } from './useWorkspacePreferences'
import { useWorkspaceSync, workspaceChannel } from './useWorkspaceSync'
import { useMotionPreference, useMediaQuery } from './useMotionPreference'
import { useThemePreference } from './useThemePreference'
import { t } from './locale'
import { useCanvasFolds } from './useCanvasFolds'
import { createCanvasPositions } from './canvasPositions'
import type { HistoryStep } from './taskUndo'
import { api, message, workspaceResourceURL } from './api'
import { scopedOutline, topicsInScope } from './outline'
import type { FlowLayout, Outline } from './outline'
import { shortcutLabel } from './shortcuts'
import { filterLabels, indexTasks, matches, matchesPriority, parseView, priorityLabels, taskQuery, viewQuery, workspaceCounts } from './model'
import type { Project, Task, ViewState } from './model'
import type { EditorState, WorkspaceWriteState } from './workspaceActions'
import type { SearchMatch } from './workspaceSearch'
import type { QuickCapturePreset } from './deepLinks'
import type { WorkspaceController } from './workspaceController'

const loadSidebar = () => import('./WorkspaceSidebar.vue')
const WorkspaceSidebar = defineAsyncComponent(loadSidebar)
const WorkspaceDialogs = defineAsyncComponent(() => import('./WorkspaceDialogs.vue'))
const WorkspaceOptions = defineAsyncComponent(() => import('./WorkspaceOptions.vue'))
const WorkspaceNotice = defineAsyncComponent(() => import('./WorkspaceNotice.vue'))
const TaskBoard = defineAsyncComponent(() => import('./TaskBoard.vue'))
const TaskInspector = defineAsyncComponent(() => import('./TaskInspector.vue'))
const DailyFocusView = defineAsyncComponent(() => import('./DailyFocusView.vue'))
const OutlineView = defineAsyncComponent(() => import('./OutlineView.vue'))
const viewEntries = [
  { view: 'mind' as const, icon: 'mind' as const, key: '' },
  { view: 'outline' as const, icon: 'outline' as const, key: '' },
  { view: 'map' as const, icon: 'map' as const, key: 'G' },
  { view: 'leaves' as const, icon: 'branch' as const, key: 'L' },
  { view: 'board' as const, icon: 'board' as const, key: '' },
  { view: 'today' as const, icon: 'ready' as const, key: '' },
  { view: 'review' as const, icon: 'overview' as const, key: '' },
] as const

const { preferences, updatePreferences } = useWorkspacePreferences()
const windowEvents = new AbortController()
const startupSearch = location.search
const launch = launchWorkspace(startupSearch, preferences.value.startupView, localStorage)
const folds = useCanvasFolds(localStorage)
const state = reactive(launch?.state ?? parseView(location.search))
let routeRevision = 0
const terminals = shallowRef<typeof import('./terminalTopics')>()
const loadTerminals = async () => { terminals.value ??= await import('./terminalTopics') }
const outlineProjections = shallowRef<typeof import('./outlineProjections')>()
const loadOutlineProjections = async () => { outlineProjections.value ??= await import('./outlineProjections') }
const dagreLayout = shallowRef<typeof import('./dagreLayout')['dagreDependencyLayout']>()
const loadDagreLayout = async () => { dagreLayout.value ??= (await import('./dagreLayout')).dagreDependencyLayout }
const lastView: Partial<Record<MainWorkspaceView, ViewState>> = {}
let reviewFrom = typeof history.state === 'string' ? history.state : undefined
const resumed = ref(launch?.resumed ?? false)
if (launch) history.replaceState(null, '', location.pathname + viewQuery(state))
const { motion, systemReduced } = useMotionPreference(preferences)
const { theme } = useThemePreference(preferences)
const error = ref('')
function readWorkspace(revision?: number) {
  const deps = [
    folds.restoring,
    sidebarDocked.value && loadSidebar(),
    state.view === 'leaves' && !terminals.value && loadTerminals(),
    projectionPending.value && loadOutlineProjections(),
    state.view === 'map' && !dagreLayout.value && loadDagreLayout(),
  ].filter(Boolean)
  const snap = api.snapshot(revision)
  return deps.length ? Promise.all([snap, ...deps]).then(([data]) => data) : snap
}
const { snapshot, loading, refresh, receive, accept: applyWorkspaceChange, adoptSnapshot } =
  useWorkspaceSync(readWorkspace, text => { error.value = text })
const canvasPositions = createCanvasPositions(localStorage)
const toast = shallowRef<{ text: string; step?: HistoryStep } | null>()
const pendingTaskWrite = shallowRef<Promise<void>>()
const writeState: WorkspaceWriteState = {
  historyCutBeforeLoad: -1, pendingTaskWrite, applyWorkspaceChange,
  broadcast: announcement => channel?.postMessage(announcement),
}
const changing = computed(() => pendingTaskWrite.value !== undefined)
const navOpen = ref(false)
const canDockSidebar = useMediaQuery('(min-width: 820px)')
const sidebarDocked = computed(() => canDockSidebar.value && preferences.value.sidebarPinned)
const sidebarOverlay = computed(() => navOpen.value && !sidebarDocked.value)
watch(sidebarDocked, docked => { if (docked) navOpen.value = false })
const searchOpen = ref(false)
const workspaceOverlay = ref<HTMLElement>()
const workspaceActions = ref<HTMLElement>()
const optionsButton = ref<HTMLButtonElement>()
const searchButton = ref<HTMLButtonElement>()
const optionsOpen = ref(false)
const navButton = ref<HTMLButtonElement>()
const setSidebarNavButton = (el: HTMLButtonElement | null) => { if (el) navButton.value = el }
const emptyAdd = ref<HTMLButtonElement>()
const search = ref<HTMLInputElement>()
const searchHasFocus = () => document.activeElement === search.value
const canvas = ref<InstanceType<typeof MindMap>>()
const board = ref<InstanceType<typeof TaskBoard>>()
const outline = ref<InstanceType<typeof OutlineView>>()
let boardFocus: ((view: NonNullable<typeof board.value>) => void) | undefined
watch(board, view => { if (view) { boardFocus?.(view); boardFocus = undefined } })
const inspector = ref<InstanceType<typeof TaskInspector>>()
const detailsOpen = ref(false)
const imagesRevision = ref(0)
const settingsOpen = ref(false)
const paletteOpen = ref(false)
const interopDialog = shallowRef<{ projectId?: number; tab?: 'export' | 'import' }>()
const quickCaptureDialog = shallowRef<QuickCapturePreset>()
const editor = shallowRef<EditorState>()
const projectMenu = shallowRef<{ project: Project; e: MouseEvent | KeyboardEvent }>()
const ctrl = shallowRef<WorkspaceController>()
let loadingCtrl: Promise<WorkspaceController | undefined> | undefined
let disposed = false
let channel: BroadcastChannel | undefined
let agentEvents: { close(): void } | undefined

const projects = computed(() => snapshot.value?.projects ?? [])
const activeProjects = computed(() => projects.value.filter(p => !p.archived))
const archivedProjects = computed(() => projects.value.filter(p => p.archived))
const allTasks = computed(() => snapshot.value?.tasks ?? [])
const projectIndex = computed(() => new Map(projects.value.map(project => [project.id, project])))
const project = computed(() => projectIndex.value.get(state.project ?? 0))
const index = computed(() => indexTasks(allTasks.value))
const counts = computed(() => workspaceCounts(allTasks.value, index.value))
const graph = computed<Outline>(previous =>
  scopedOutline(state.project ? projects.value : activeProjects.value, allTasks.value, { projectId: project.value?.id, branch: state.branch }, previous))
const scope = computed(() => {
  const onlyLeaves = state.view === 'leaves'
  if (!state.branch && !onlyLeaves) return project.value ? graph.value.projectTasks! : allTasks.value
  const tasks: Task[] = []
  for (const topic of topicsInScope(graph.value)) if (topic.task && (!onlyLeaves || !topic.children.length)) tasks.push(topic.task)
  return tasks
})
const serverSearch = shallowRef<{ query: string; matches: ReadonlyMap<number, SearchMatch> }>()
let searchTimer = 0
let searchAbort: AbortController | undefined
watch([() => state.query, () => project.value?.id, () => snapshot.value?.revision], ([raw, pid]) => {
  clearTimeout(searchTimer)
  searchAbort?.abort()
  const trimmed = raw.trim()
  if (!trimmed || serverSearch.value?.query !== trimmed) serverSearch.value = undefined
  if (!trimmed) return
  const controller = searchAbort = new AbortController()
  searchTimer = setTimeout(() => {
    void import('./workspaceSearch').then(m => m.searchWorkspaceTasks(trimmed, pid, controller.signal)).then(found => {
      if (!disposed && searchAbort === controller) serverSearch.value = found ? { query: trimmed, matches: found } : undefined
    })
  }, 110)
})
const visible = computed<Task[]>(previous => {
  const { filter, priority, owner, query } = state
  const text = query.trim().toLowerCase()
  if (filter === 'all' && !priority && !text && !owner) return scope.value
  const matchesText = text && taskQuery(text), remote = text && serverSearch.value?.query === query.trim() ? serverSearch.value.matches : undefined, indexed = index.value
  const result = scope.value.filter(task => (!owner || task.owner === owner) &&
    (!matchesText || matchesText(task) || Boolean(remote?.has(task.id))) &&
    matches(task, filter, indexed) && matchesPriority(task, priority))
  return result.length === previous?.length && result.every((task, i) => task === previous[i]) ? previous : result
})
const collapsedProjectProgress = computed(() => {
  if (!canDockSidebar.value || sidebarDocked.value || sidebarOverlay.value || !project.value || state.branch || filtering.value || state.view === 'board' || state.view === 'leaves') return ''
  const tasks = graph.value.projectTasks
  if (!tasks?.length) return ''
  let done = 0
  for (const item of tasks) if (index.value.completed.has(item.id)) done++
  return `${done}/${tasks.length}`
})
const selected = computed(() => index.value.tasks.get(state.task ?? 0))
const title = computed(() => project.value?.name ?? t('任务总览'))
const scopeLabel = computed(() => {
  const b = (state.view === 'leaves' || filtering.value) && index.value.tasks.get(state.branch ?? 0)
  const p = state.priority === 'any' ? t('已设等级') : state.priority ? t(priorityLabels[state.priority]) : ''
  const name = (b && b.title) || project.value?.name || state.owner || p || (state.filter !== 'all' ? t(filterLabels[state.filter]) : '')
  return state.view !== 'leaves' ? name : (name ? name + ' · ' : '') + t('末端任务')
})
const isDailyView = computed(() => state.view === 'today' || state.view === 'review')
const isDiagramView = computed(() => state.view === 'mind' || state.view === 'map' || state.view === 'leaves')
const diagramLayout = computed<FlowLayout>(() => state.view === 'map' || state.view === 'leaves' ? state.view : 'mind')
const filtering = computed(() => state.filter !== 'all' || Boolean(state.priority || state.query || state.owner))
const projectionPending = computed(() => !outlineProjections.value && (state.view === 'map' || state.view === 'mind' && filtering.value))
watch(projectionPending, needed => {
  if (needed && snapshot.value) void loadOutlineProjections().catch(e => { if (projectionPending.value) error.value = message(e) })
})
watch(() => state.view === 'map', isMap => {
  if (isMap && !dagreLayout.value) void loadDagreLayout().catch(() => undefined)
}, { immediate: true })
const emptyView = computed(() => !isDailyView.value && (projectionPending.value || !visible.value.length &&
  (!projects.value.length || state.view === 'board' || filtering.value && state.view !== 'leaves')))
const mind = computed(() => emptyView.value || !isDiagramView.value ? undefined : canvas.value)
watch(() => snapshot.value && !isDailyView.value && state.view !== 'leaves' && !filtering.value ? viewQuery(state) : undefined, query => {
  if (query !== undefined) rememberWorkspace(localStorage, query, state.view === 'board' ? 'board' : state.view === 'map' ? 'map' : 'mind')
}, { flush: 'post' })
const showInspector = computed(() => state.view === 'board' || isDailyView.value || detailsOpen.value ? selected.value : undefined)
const reviewOrigin = () => state.view === 'leaves' && reviewFrom ? parseView(reviewFrom) : undefined
const previousView = (view: MainWorkspaceView) => lastView[view] ?? recallWorkspace(localStorage, view)
function rememberLeavingView(next: ViewState['view']) {
  const current = state.view
  if (next !== current && (next === 'board' || current === 'board')) {
    const view: MainWorkspaceView = current === 'board' ? 'board' : current === 'map' ? 'map' : 'mind'
    lastView[view] = { ...(reviewOrigin() ?? state), view }
  }
}
function navigate(fields: Partial<ViewState>, replace = false) {
  inspector.value?.resetTrail()
  const next = { ...state, ...fields }
  rememberLeavingView(next.view)
  if (next.view !== 'leaves') reviewFrom = undefined
  else if (state.view !== 'leaves') reviewFrom = viewQuery(state)
  const url = location.pathname + viewQuery(next)
  if (url !== location.pathname + location.search) {
    routeRevision++; resumed.value = false
    history[replace ? 'replaceState' : 'pushState'](reviewFrom, '', url)
  }
  Object.assign(state, next)
}
const activeFilterChips = computed(() => ([
  state.filter !== 'all' ? ['filter', t(filterLabels[state.filter])] as const : null,
  state.priority ? ['priority', state.priority === 'any' ? t('已设等级') : t(priorityLabels[state.priority])] as const : null,
  state.owner ? ['owner', state.owner] as const : null,
]).filter((x): x is readonly ['filter' | 'priority' | 'owner', string] => x !== null))
const clearFilterChip = (key: 'filter' | 'priority' | 'owner') => { detailsOpen.value = false; navigate({ [key]: key === 'filter' ? 'all' : '', task: null }, true) }
const queryChanged = (event: Event) => { detailsOpen.value = false; navigate({ query: (event.target as HTMLInputElement).value, task: null }, true) }
const clearMindFilters = () => navigate({ filter: 'all', priority: '', query: '', owner: '' }, true)
const focusMindBranch = (branch: number | null) => navigate({ branch })

const appRefs = {
  state, preferences, motion, theme, systemReduced, snapshot, projects, allTasks, projectIndex, project, index, counts,
  graph, scope, visible, selected, filtering, resumed, error, changing, navOpen, canDockSidebar, sidebarDocked,
  sidebarOverlay, searchOpen, optionsOpen, detailsOpen, settingsOpen, paletteOpen, interopDialog, quickCaptureDialog, editor, projectMenu, toast, showInspector,
  workspaceActions, optionsButton, searchButton, navButton, emptyAdd, search, canvas, mind, board, outline, inspector,
  writeState, isDisposed: () => disposed, getRouteRevision: () => routeRevision, bumpRouteRevision: () => { routeRevision++ },
  getReviewFrom: () => reviewFrom, setReviewFrom: (v: string | undefined) => { reviewFrom = v },
  reviewOrigin, rememberLeavingView, previousView, navigate, updatePreferences, refresh, adoptSnapshot,
  loadOutlineProjections, hasTerminals: () => Boolean(terminals.value), loadTerminals,
  setBoardFocus: (fn: (view: { focusTask: (id: number) => Promise<boolean> | boolean }) => void) => { boardFocus = fn },
}
const loadCtrl = () => ctrl.value ? Promise.resolve(ctrl.value)
  : loadingCtrl ??= import('./workspaceController').then(m => ctrl.value = m.createWorkspaceController(appRefs), () => { loadingCtrl = undefined; return undefined })
const act = <K extends keyof WorkspaceController>(fn: K, ...args: unknown[]) =>
  void (ctrl.value ? (ctrl.value[fn] as (...a: unknown[]) => unknown)(...args) : loadCtrl().then(c => (c?.[fn] as ((...a: unknown[]) => unknown) | undefined)?.(...args)))
const actAsync = <K extends keyof WorkspaceController>(fn: K, ...args: unknown[]) =>
  (ctrl.value ? (ctrl.value[fn] as (...a: unknown[]) => unknown)(...args)
    : loadCtrl().then(c => (c?.[fn] as ((...a: unknown[]) => unknown) | undefined)?.(...args))) as Promise<never>

watch(snapshot, (_, before) => {
  if (ctrl.value) ctrl.value.checkRoute(before)
  else if (state.project && !project.value) navigate({ project: null }, true)
}, { flush: 'sync' })
watch(snapshot, () => {
  if (state.task && !changing.value && filtering.value) void act('run', 'runCheckPeerFilter', state.task, document.activeElement, location.search)
})
const receiveNotice = (data: unknown) => receive(data, rev => {
  if (ctrl.value) ctrl.value.cutHistory(rev)
  else writeState.historyCutBeforeLoad = Math.max(writeState.historyCutBeforeLoad, rev)
}, task => { if (inspector.value?.taskId === task) imagesRevision.value++ })
const hideLeavingPanel = (el: Element) => el.setAttribute('aria-hidden', 'true')
const captureViewFocus = () => {
  const revision = routeRevision, focused = document.activeElement
  return () => !disposed && revision === routeRevision && (document.activeElement === focused || document.activeElement === document.body)
}
function onKeyboard(event: KeyboardEvent) {
  if (ctrl.value) { ctrl.value.keyboard(event); return }
  if ((event.metaKey || event.ctrlKey) && !event.altKey) event.preventDefault()
  void loadCtrl().then(c => c?.keyboard(event))
}
onMounted(() => {
  void loadCtrl()
  const opt = { signal: windowEvents.signal }
  for (const [n, fn] of [
    ['popstate', () => act('restore')], ['keydown', onKeyboard], ['beforepaste', (e: Event) => act('pasteOverview', e)],
    ['paste', (e: Event) => act('pasteOverview', e)], ['pointerdown', (e: PointerEvent) => act('dismissOptions', e)],
    ['parallel:command', (e: Event) => act('desktopCommand', e)], ['weave:deeplink', (e: Event) => act('handleDeepLink', (e as CustomEvent<unknown>).detail)], ['focus', () => snapshot.value && refresh()],
  ] as const) window.addEventListener(n, fn as EventListener, opt)
  if (typeof BroadcastChannel !== 'undefined') (channel = new BroadcastChannel(workspaceChannel)).onmessage = ({ data }) => { void receiveNotice(data) }
  void import('./workspaceEvents').then(m => {
    if (disposed) return
    agentEvents = m.connectWorkspaceEvents({
      resolveURL: workspaceResourceURL,
      getRevision: () => snapshot.value?.revision,
      onNotice: data => { void receiveNotice(data) },
      onFallback: () => { void refresh() },
    })
  }, () => undefined)
  void refresh().then(() => nextTick(() => {
    if (snapshot.value) {
      performance.mark('parallel-workspace-ready')
      if (startupSearch.includes('deeplink=')) act('handleStartupDeepLink', startupSearch)
    }
  }))
})
onBeforeUnmount(() => {
  disposed = true
  clearTimeout(searchTimer)
  searchAbort?.abort()
  windowEvents.abort()
  channel?.close()
  agentEvents?.close()
})
onUnmounted(() => { if (editor.value?.type === 'task') editor.value.draft.release() })
</script>

<template>
  <div class="app-shell" :class="{ 'is-mind': isDiagramView, 'sidebar-docked': sidebarDocked }" :data-motion="motion"
    :style="{ '--ui-text-card': preferences.cardFontSize + 'px' }"
    @keydown.capture="ctrl?.pendingPanelKey($event)"
    @dragover.capture="act('imageDrop', $event)" @dragleave.capture="act('imageDrop', $event)" @drop.capture="act('imageDrop', $event)">
    <Transition name="overlay-fade" @before-leave="hideLeavingPanel">
      <div v-if="sidebarOverlay" class="nav-scrim" aria-hidden="true" @click="act('closeNavigation')"></div>
    </Transition>
    <Transition name="sidebar-panel" @before-leave="hideLeavingPanel">
      <WorkspaceSidebar v-if="sidebarOverlay || sidebarDocked"
        :state :sidebar-docked="sidebarDocked" :has-snapshot="Boolean(snapshot)" :has-mind="Boolean(mind)"
        :inert="Boolean(settingsOpen || paletteOpen || interopDialog || quickCaptureDialog)"
        :project :active-projects="activeProjects" :archived-projects="archivedProjects" :counts :ctrl
        :set-nav-button="setSidebarNavButton"
        @toggle-navigation="act('run', 'runToggleNavigation')"
        @switch-view="v => act('switchView', v)"
        @navigate-scope="(f, pid) => act('navigateScope', f, pid)"
        @edit-project="act('editProject')"
        @project-menu="p => { projectMenu = p }"
        @start-project-drag="(e, id) => act('startProjectDrag', e, id)"
        @open-settings="act('openSettings')"
        @open-help="act('run', 'runOpenHelp')" />
    </Transition>

    <main class="main-workspace" :class="{ inspecting: showInspector }" :inert="sidebarOverlay || settingsOpen || paletteOpen || !!interopDialog || !!quickCaptureDialog || undefined">
      <header class="workspace-overlay">
        <div ref="workspaceOverlay" class="workspace-context">
          <button v-if="!sidebarDocked && !sidebarOverlay" ref="navButton" class="document-trigger" type="button"
            data-sidebar-toggle :aria-label="t('打开工作区导航')" :title="t('工作区导航')" aria-expanded="false" @click="act('run', 'runToggleNavigation')">
            <img src="/brand.svg" width="22" height="22" alt="">
            <span>Weave</span>
            <Icon name="down" :size="13" />
          </button>
          <button v-if="project && !state.branch && state.view !== 'leaves' && state.view !== 'board'" type="button"
            class="document-scope document-project" :aria-label="t('编辑项目') + ' ' + project.name" aria-haspopup="dialog"
            :title="t('编辑项目') + ' · ' + project.name" @click="act('editProject', project)">
            <span>{{ project.name }}</span><Icon name="edit" :size="12" />
          </button>
          <span v-else-if="scopeLabel && (state.view !== 'board' || filtering || state.branch)" class="document-scope" :title="scopeLabel">{{ scopeLabel }}</span>
          <span v-if="collapsedProjectProgress" class="document-progress">{{ collapsedProjectProgress }}</span>
          <div v-if="!sidebarDocked && !sidebarOverlay" class="compact-views" role="group" :aria-label="t('切换视图')">
            <button v-for="item in viewEntries" :key="item.view" type="button" class="compact-view-btn"
              :aria-pressed="state.view === item.view" :aria-label="t(workspaceViews[item.view])"
              :title="t(workspaceViews[item.view]) + (item.key ? ' · ' + item.key : '')" @click="act('switchView', item.view)">
              <Icon :name="item.icon" :size="14" />
            </button>
          </div>
          <button v-for="[key, label] in activeFilterChips" :key="key" type="button" class="filter-chip"
            :aria-label="t('清除筛选') + ' ' + label" :title="t('清除筛选')" @click="clearFilterChip(key)">
            <span>{{ label }}</span><Icon name="close" :size="11" />
          </button>
          <button v-if="state.view === 'leaves' || state.branch" type="button" class="mind-back"
            @click="state.view === 'leaves' ? act('toggleTerminalView') : act('returnToMap')">
            <Icon name="back" :size="14" />{{ t(state.view === 'leaves' ? '返回导图' : '返回全图') }}
          </button>
        </div>
        <div ref="workspaceActions" class="workspace-tools" role="group" :aria-label="t('工作区工具')">
          <button ref="searchButton" type="button" class="icon-button" :aria-label="t('打开任务搜索')"
            :title="t('搜索任务') + ' · ' + shortcutLabel('CmdOrCtrl', 'F')" :aria-expanded="Boolean((searchOpen || state.query) && !optionsOpen)"
            @click="act('run', 'runShowSearch')"><Icon name="search" :size="17" /></button>
          <button type="button" class="icon-button tool-add" :aria-label="t('新建任务')" :disabled="!snapshot"
            :title="t('新建任务') + ' · ' + shortcutLabel('CmdOrCtrl', 'N')" @click="act('addTask')"><Icon name="plus" :size="18" /></button>
          <button ref="optionsButton" type="button" class="icon-button" :aria-label="t('工作区选项')" :title="t('筛选与画布选项')"
            :aria-expanded="optionsOpen" :aria-controls="optionsOpen ? 'workspace-options' : undefined" :data-filtered="state.filter !== 'all' || !!state.priority || !!state.owner"
            @click="act('toggleOptions')"><Icon name="controls" :size="17" /></button>
          <Transition name="task-menu" @before-leave="hideLeavingPanel">
            <form v-if="(searchOpen || state.query) && !optionsOpen" class="search-field document-search" role="search" @submit.prevent>
              <Icon name="search" :size="16" />
              <input ref="search" :aria-label="t('搜索任务')" type="search" :value="state.query" maxlength="140" :placeholder="t('搜索任务')"
                @input="queryChanged" @keydown.enter="act('searchConfirm', $event)">
              <span v-if="state.query" class="search-count">{{ visible.length }}</span>
              <button class="icon-button" type="button" :aria-label="t('关闭搜索')" @click="act('closeSearch')"><Icon name="close" :size="15" /></button>
            </form>
          </Transition>
          <Transition name="task-menu" @before-leave="hideLeavingPanel">
            <WorkspaceOptions v-if="optionsOpen" :filter="state.filter" :priority="state.priority" :owner="state.owner" :tasks="scope"
              :filtered="filtering" :visible-count="visible.length"
              :overview-open="mind?.overviewOpen"
              @filter="(e, f) => act('run', 'runScopeFilterChanged', e, f)" @reset="act('resetFilters')"
              @overview="mind?.toggleOverview(); act('closeOptions')"
              @help="act('run', 'runOpenHelp')" @settings="act('openSettings')" />
          </Transition>
        </div>
      </header>

      <div class="workspace-body">
        <div v-if="state.view === 'board'" class="workspace-heading">
          <div class="heading-line">
            <h1 :title="title">{{ title }}</h1>
            <button v-if="project" class="icon-button" :aria-label="t('编辑项目')" @click="act('editProject', project)"><Icon name="edit" :size="16" /></button>
          </div>
        </div>

        <div v-if="error" class="workspace-error" role="alert">
          <Icon name="blocked" :size="17" /><span>{{ error }}</span>
          <button class="text-button" :disabled="loading" @click="refresh">{{ t('刷新') }}</button>
        </div>
        <div class="view-region" :class="{ 'has-inspector': showInspector }">
          <div v-if="emptyView" class="empty-view">
            <span class="empty-icon"><Icon :name="filtering ? 'search' : state.view === 'leaves' ? 'branch' : state.view" :size="28" /></span>
            <h2 v-if="!snapshot || projectionPending">{{ t(error ? '加载失败' : '正在加载…') }}</h2>
            <template v-else-if="filtering">
              <h2>{{ t('没有匹配的任务') }}</h2>
              <button class="button quiet" @click="act('resetFilters')">{{ t('重置筛选') }}</button>
            </template>
            <template v-else>
              <h2>{{ t(projects.length ? '这里还没有任务' : '还没有任务') }}</h2>
              <p class="empty-hint">{{ t('新建任务，或直接粘贴缩进清单开始规划') }}</p>
              <div class="empty-actions">
                <button ref="emptyAdd" class="button primary" @click="act('addTask')"><Icon name="plus" :size="16" />{{ t('新建任务') }}</button>
                <button v-if="!projects.length" type="button" class="button quiet" @click="act('editProject')">{{ t('新建项目') }}</button>
              </div>
            </template>
          </div>
          <MindMap v-if="isDiagramView && (!emptyView || canvas && (projectionPending || searchHasFocus()))" ref="canvas" :hidden="emptyView"
            :layout="diagramLayout" :background="preferences.background" :motion :theme :changing :tasks="allTasks" :projects :index :graph
            :terminals :outline-projections :dagre-layout="dagreLayout" :load-outline-projections="loadOutlineProjections"
            :card-size="preferences.cardSize" :card-width="preferences.cardWidth" :card-height="preferences.cardHeight" :card-font-size="preferences.cardFontSize"
            :show-owner="preferences.showOwner" :show-levels="preferences.showLevels" :mind-align="preferences.mindAlign" :mind-layout="preferences.mindLayout"
            :hide-project-heading="Boolean(canDockSidebar && !sidebarDocked && !sidebarOverlay && project && !state.branch && !filtering && (state.view === 'mind' || state.view === 'map'))"
            :results="filtering ? visible : undefined" :project-id="project?.id" :branch="state.branch" :selected="state.task"
            :positions="canvasPositions" :folds :resume-position="resumed"
            :toolbar="workspaceOverlay" :tools="workspaceActions" :inspecting="Boolean(showInspector)"
            :create="(b, p) => actAsync('saveNewTasks', b, p)" :paste-plan="(tx, pid, pa) => actAsync('pastePlan', tx, pid, pa)"
            :write-task="(tk, m) => actAsync('writeTask', tk, m)" :write-topic-groups="(mv, id) => actAsync('writeTopicGroups', mv, id)"
            :capture-view-focus="captureViewFocus" :refresh
            @select="id => act('pickMindTask', id)" @branch="focusMindBranch" @return-to-map="act('returnToMap')"
            @details="id => act('inspectMindTask', id)" @toggle-details="id => act('toggleMindDetails', id)"
            @toggle-terminals="act('toggleTerminalView')" @toggle-dependency-graph="act('toggleDependencyGraph')"
            @review-branch="id => act('switchView', 'leaves', id)" @locate-in-diagram="id => act('run', 'runLocateInDiagram', id)"
            @status="(tk, st) => act('changeStatus', tk, st)" @marks="(tk, mk) => act('changeMarks', tk, mk)"
            @create-task="act('addTask')" @clear-filters="clearMindFilters"
            @card-width="cardWidth => updatePreferences({ cardWidth })"
            @attach-images="(id, files) => act('run', 'runAttachDroppedImages', id, files)"
            @edit-project="id => act('editProject', projectIndex.get(id))" />
          <DailyFocusView v-else-if="isDailyView" :mode="state.view === 'review' ? 'review' : 'today'"
            :project-id="project?.id" :projects="projectIndex" :index :selected="state.task" :busy="changing"
            :revision="snapshot?.revision"
            @select="id => act('selectTask', id)" @locate="id => act('run', 'runLocateInDiagram', id)"
            @status="(tk, st) => act('changeStatus', tk, st)" @switch-mode="m => act('switchView', m)" />
          <OutlineView v-else-if="state.view === 'outline' && !emptyView" ref="outline"
            :graph :index :projects="projectIndex" :visible-tasks="filtering ? visible : undefined"
            :selected="state.task" :busy="changing"
            :create="(b, p) => actAsync('saveNewTasks', b, p)"
            :write-task="(tk, m) => actAsync('writeTask', tk, m)"
            @select="id => act('pickMindTask', id)" @details="id => act('inspectMindTask', id)"
            @locate="id => act('run', 'runLocateInDiagram', id)"
            @status="(tk, st) => act('changeStatus', tk, st)" />
          <TaskBoard v-else-if="!emptyView" ref="board" :key="project?.id ?? 0" :tasks="visible" :all-tasks="allTasks" :projects="projectIndex" :project-id="project?.id" :index :selected="state.task" :busy="changing"
            :card-font-size="preferences.cardFontSize" :write-task="(tk, m) => actAsync('writeTask', tk, m)" :refresh
            @select="id => act('selectTask', id)" @move="(tk, st) => act('changeStatus', tk, st)" @add="st => act('addTask', st)" />
          <Transition name="overlay-fade" @before-leave="hideLeavingPanel">
            <button v-if="showInspector" class="inspector-scrim" :aria-label="t('收起详情')" @click="act('closeInspector')"></button>
          </Transition>
          <Transition name="inspector-panel" @before-leave="hideLeavingPanel">
            <TaskInspector v-if="showInspector" ref="inspector" :anchor="showInspector" :projects="projectIndex" :index="index" :busy="changing"
              :apply="(c, w) => actAsync('acceptImages', c, w)" :images-revision="imagesRevision"
              :locate-in-map="state.view === 'board' || state.view === 'outline' || state.view === 'leaves' || isDailyView"
              :save-details="(tk, d) => actAsync('saveTaskDetails', tk, d)" :all-tasks="allTasks"
              :write-task="(tk, m) => actAsync('writeTask', tk, m)" :refresh
              @close="act('closeInspector')" @locate="id => act('run', 'runLocateInDiagram', id)"
              @edit="tk => act('editTask', tk)" @status="(tk, st) => act('changeStatus', tk, st)"
              @marks="(tk, mk) => act('changeMarks', tk, mk)" @reviewed="res => act('handleTaskReviewed', res)"
              @ready="act('focusMindInspector')" />
          </Transition>
        </div>
      </div>
      <WorkspaceNotice v-if="toast !== undefined" :feedback="toast" :changing @dismiss="toast = null" @replay="c => act('replayTaskChange', c)" />
    </main>

    <WorkspaceDialogs v-if="(settingsOpen || editor || projectMenu || paletteOpen || interopDialog || quickCaptureDialog) && ctrl" :ctrl />
  </div>
</template>
