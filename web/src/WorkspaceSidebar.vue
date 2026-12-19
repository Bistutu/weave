<script setup lang="ts">
import { computed, ref } from 'vue'
import Icon from './Icon.vue'
import { filterLabels } from './model'
import type { Project, ViewState } from './model'
import { workspaceViews } from './workspaceViews'
import type { WorkspaceView } from './workspaceViews'
import type { WorkspaceController } from './workspaceController'
import { t } from './locale'

const viewEntries = [
  { view: 'mind' as const, icon: 'mind' as const, key: '' },
  { view: 'outline' as const, icon: 'outline' as const, key: '' },
  { view: 'map' as const, icon: 'map' as const, key: 'G' },
  { view: 'leaves' as const, icon: 'branch' as const, key: 'L' },
  { view: 'board' as const, icon: 'board' as const, key: '' },
  { view: 'today' as const, icon: 'ready' as const, key: '' },
  { view: 'review' as const, icon: 'overview' as const, key: '' },
] as const
const quickLinks = [{ filter: 'all', icon: 'overview' }, { filter: 'ready', icon: 'ready' }, { filter: 'blocked', icon: 'blocked' }] as const

const props = defineProps<{
  state: ViewState
  sidebarDocked: boolean
  hasSnapshot: boolean
  hasMind: boolean
  inert: boolean
  project?: Project
  activeProjects: Project[]
  archivedProjects: Project[]
  counts: { all: number; ready: number; blocked: number; projects: Map<number, number> }
  ctrl?: WorkspaceController
  setNavButton: (el: HTMLButtonElement | null) => void
}>()

const emit = defineEmits<{
  toggleNavigation: []
  switchView: [view: WorkspaceView]
  navigateScope: [filter: 'all' | 'ready' | 'blocked', projectId: number | null]
  editProject: []
  projectMenu: [payload: { project: Project; e: MouseEvent | KeyboardEvent }]
  startProjectDrag: [event: DragEvent, id: number]
  openSettings: []
  openHelp: []
}>()

const archivedExpanded = ref(false)
const sidebarToggleLabel = computed(() => t(props.sidebarDocked ? '取消固定侧栏' : '关闭工作区导航'))
</script>

<template>
  <aside class="sidebar" id="workspace-navigation" :aria-label="t('工作区导航')" :inert="inert || undefined">
    <div class="brand">
      <img src="/brand.svg" alt="" width="39" height="39">
      <strong>Weave</strong>
      <button :ref="el => setNavButton(el as HTMLButtonElement | null)" class="icon-button sidebar-toggle" type="button" data-sidebar-toggle
        :aria-label="sidebarToggleLabel" :title="sidebarToggleLabel"
        aria-expanded="true" aria-controls="workspace-navigation" @click="emit('toggleNavigation')">
        <Icon :name="sidebarDocked ? 'pin' : 'close'" :size="16" />
      </button>
    </div>
    <nav class="sidebar-scroll">
      <div class="menu-section view-switch" :aria-label="t('视图')">
        <button v-for="item in viewEntries" :key="item.view" type="button" class="nav-item"
          :aria-pressed="state.view === item.view" :aria-keyshortcuts="item.key || undefined" @click="emit('switchView', item.view)">
          <Icon :name="item.icon" :size="17" /><span>{{ t(workspaceViews[item.view]) }}</span><kbd v-if="item.key" aria-hidden="true">{{ item.key }}</kbd>
        </button>
      </div>
      <div class="nav-group">
        <h2>{{ t('工作区') }}</h2>
        <button v-for="item in quickLinks" :key="item.filter" class="nav-item" type="button"
          :aria-current="!project && !state.branch && state.filter === item.filter && !state.priority && !state.query && !state.owner ? 'page' : undefined"
          @click="emit('navigateScope', item.filter, null)">
          <Icon :name="item.icon" :size="17" />
          <span>{{ t(filterLabels[item.filter]) }}</span>
          <small v-if="hasSnapshot">{{ counts[item.filter] }}</small>
        </button>
      </div>
      <div class="nav-group projects-group" @dragend="ctrl?.clearProjectHint()">
        <div class="nav-group-header">
          <h2>{{ t('项目') }}</h2>
          <button class="icon-button" :aria-label="t('新建项目')" :title="t('新建项目')" :disabled="!hasSnapshot" @click="emit('editProject')"><Icon name="plus" :size="17" /></button>
        </div>
        <div v-for="p in activeProjects" :key="p.id" class="project-row">
          <button class="nav-item project-item" type="button" draggable="true"
            aria-keyshortcuts="F2 Shift+F10 Alt+ArrowUp Alt+ArrowDown" :title="t('{name} · 拖动排序，右键菜单', { name: p.name })"
            :aria-current="project?.id === p.id ? 'page' : undefined" @click="emit('navigateScope', 'all', p.id)"
            @contextmenu.prevent="emit('projectMenu', { project: p, e: $event })" @keydown="ctrl?.projectKey($event, p)"
            @dragstart="emit('startProjectDrag', $event, p.id)" @dragover="ctrl?.projectDrop($event, p.id)"
            @dragleave="ctrl?.clearProjectHint($event)" @drop="ctrl?.projectDrop($event, p.id)">
            <span class="project-glyph" :data-color="p.color"><Icon name="project" :size="13" /></span>
            <span :title="p.name">{{ p.name }}</span>
            <small>{{ counts.projects.get(p.id) ?? 0 }}</small>
          </button>
          <button type="button" class="icon-button project-row-more" :aria-label="t('项目操作')"
            :title="t('项目操作')" @click.stop="emit('projectMenu', { project: p, e: $event })"><Icon name="menu" :size="14" /></button>
        </div>
        <div v-if="archivedProjects.length" class="archived-projects">
          <button type="button" class="archived-projects-toggle" :aria-expanded="archivedExpanded"
            @click="archivedExpanded = !archivedExpanded">
            <Icon name="chevron" :size="12" :class="{ rotated: archivedExpanded }" />
            <span>{{ t('已归档项目') }}</span>
            <small>{{ archivedProjects.length }}</small>
          </button>
          <div v-if="archivedExpanded" class="archived-projects-list">
            <div v-for="p in archivedProjects" :key="p.id" class="project-row">
              <button class="nav-item project-item archived-project-item" type="button"
                :aria-current="project?.id === p.id ? 'page' : undefined" @click="emit('navigateScope', 'all', p.id)"
                @contextmenu.prevent="emit('projectMenu', { project: p, e: $event })">
                <span class="project-glyph" :data-color="p.color"><Icon name="project" :size="13" /></span>
                <span :title="p.name">{{ p.name }}</span>
                <small>{{ counts.projects.get(p.id) ?? 0 }}</small>
              </button>
              <button type="button" class="icon-button project-row-more" :aria-label="t('项目操作')"
                :title="t('项目操作')" @click.stop="emit('projectMenu', { project: p, e: $event })"><Icon name="menu" :size="14" /></button>
            </div>
          </div>
        </div>
      </div>
    </nav>
    <div class="sidebar-footer">
      <button type="button" class="nav-item" @click="emit('openSettings')">
        <Icon name="settings" :size="16" /><span>{{ t('设置') }}</span>
      </button>
      <button v-if="hasMind" type="button" class="icon-button sidebar-help" :aria-label="t('导图快捷键')" :title="t('导图快捷键') + ' · ?'"
        @click="emit('openHelp')"><Icon name="keys" :size="16" /></button>
    </div>
  </aside>
</template>
