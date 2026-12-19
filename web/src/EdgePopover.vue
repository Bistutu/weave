<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import type { Task } from './model'
import { dependencyKindLabels } from './edgeHitTest'
import type { DependencyKind } from './edgeHitTest'
import { t } from './locale'

export interface EdgePopoverAnchor {
  fromKey: string
  toKey: string
  fromTask: Task
  toTask: Task
  kind: DependencyKind
  style: 'resolved' | 'pending'
  view: DOMRectReadOnly
  clientX: number
  clientY: number
}

const props = defineProps<{
  edge: EdgePopoverAnchor
  busy: boolean
}>()

const emit = defineEmits<{
  close: []
  jump: [taskId: number]
  remove: [fromTask: Task, toTask: Task]
}>()

const panel = ref<HTMLElement>()

function placePopover() {
  const el = panel.value
  if (!el) return
  const { view, clientX, clientY } = props.edge
  const width = el.offsetWidth
  const height = el.offsetHeight
  const x = clientX - view.left - width / 2
  const below = clientY - view.top + 12
  const above = clientY - view.top - height - 12
  const top = below + height <= view.height - 8 ? below : above
  el.style.left = Math.max(8, Math.min(x, view.width - width - 8)) + 'px'
  el.style.top = Math.max(8, Math.min(top, view.height - height - 8)) + 'px'
}

onMounted(() => {
  placePopover()
  panel.value?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
})
watch(() => props.edge, placePopover)
</script>

<template>
  <div ref="panel" class="edge-popover" data-testid="edge-popover" role="dialog" :aria-label="t('依赖关系')"
    @keydown.esc.stop.prevent="emit('close')">
    <div class="edge-popover-head">
      <span class="edge-kind-badge" data-testid="edge-kind-badge" :data-kind="edge.kind">
        {{ t(dependencyKindLabels[edge.kind]) }}
      </span>
      <span class="edge-state-tag" :data-style="edge.style">
        {{ t(edge.style === 'resolved' ? '前置已完成' : '待前置完成') }}
      </span>
      <button type="button" class="icon-button edge-close" :aria-label="t('关闭')" @click="emit('close')">
        <Icon name="close" :size="14" />
      </button>
    </div>

    <div class="edge-relation" role="group" :aria-label="t('依赖连线两端任务')">
      <button type="button" class="edge-task-jump" data-testid="edge-jump-from"
        :title="t('跳转到前置任务')" @click="emit('jump', edge.fromTask.id)">
        <span class="edge-task-role">{{ t('前置任务') }}</span>
        <span class="edge-task-title">{{ edge.fromTask.title }}</span>
      </button>
      <span class="edge-arrow" aria-hidden="true">→</span>
      <button type="button" class="edge-task-jump" data-testid="edge-jump-to"
        :title="t('跳转到后置任务')" @click="emit('jump', edge.toTask.id)">
        <span class="edge-task-role">{{ t('后置任务') }}</span>
        <span class="edge-task-title">{{ edge.toTask.title }}</span>
      </button>
    </div>

    <div class="edge-popover-foot">
      <button type="button" class="edge-remove-btn" data-testid="edge-remove-btn"
        :disabled="busy" @click="emit('remove', edge.fromTask, edge.toTask)">
        <Icon name="close" :size="13" />
        <span>{{ t('移除依赖') }}</span>
      </button>
    </div>
  </div>
</template>

<style>
.edge-popover {
  position: absolute;
  z-index: 7;
  width: min(320px, calc(100% - 16px));
  padding: 10px 12px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-panel);
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-menu);
  display: grid;
  gap: 8px;
}
.edge-popover-head {
  display: flex;
  align-items: center;
  gap: 6px;
}
.edge-kind-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: var(--ui-radius-xs);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.4;
}
.edge-kind-badge[data-kind="blocks"] {
  color: var(--ui-blocked);
  background: var(--ui-card-blocked);
}
.edge-kind-badge[data-kind="waits_for"] {
  color: var(--ui-waiting);
  background: var(--ui-card-waiting);
}
.edge-kind-badge[data-kind="discovered_from"] {
  color: var(--ui-review);
  background: var(--ui-card-review);
}
.edge-state-tag {
  font-size: 11px;
  color: var(--ui-muted);
}
.edge-state-tag[data-style="resolved"] {
  color: var(--ui-done);
}
.edge-close {
  margin-inline-start: auto;
}
.edge-relation {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 6px;
}
.edge-task-jump {
  display: grid;
  gap: 2px;
  text-align: left;
  padding: 6px 8px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-card);
  background: var(--ui-control);
  color: var(--ui-ink);
  min-width: 0;
  transition: background-color var(--status-time) ease, border-color var(--status-time) ease;
}
.edge-task-jump:hover {
  background: var(--ui-hover);
  border-color: var(--ui-brand);
}
.edge-task-jump:focus-visible, .edge-remove-btn:focus-visible {
  outline: 2px solid var(--ui-focus);
  outline-offset: 2px;
}
.edge-task-role {
  font-size: 10px;
  font-weight: 600;
  color: var(--ui-muted);
}
.edge-task-title {
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.edge-arrow {
  color: var(--ui-muted);
  font-size: 13px;
  font-weight: 600;
}
.edge-popover-foot {
  display: flex;
  justify-content: flex-end;
  padding-top: 6px;
  border-top: 1px solid var(--ui-line);
}
.edge-remove-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--ui-radius-control);
  background: var(--ui-card-blocked);
  color: var(--ui-blocked);
  font-size: 12px;
  font-weight: 600;
  transition: background-color var(--status-time) ease, opacity var(--status-time) ease;
}
.edge-remove-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--ui-blocked) 16%, var(--ui-paper));
}
.edge-remove-btn:disabled {
  opacity: .48;
  cursor: not-allowed;
}
</style>
