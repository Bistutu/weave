<script setup lang="ts">
import { defineAsyncComponent } from 'vue'
import type { MindController } from './mindController'
import type { Task } from './model'
import type { TaskMarks } from './taskUndo'

const ShortcutGuideDialog = defineAsyncComponent(() => import('./ShortcutGuideDialog.vue'))
const CanvasOverview = defineAsyncComponent(() => import('./CanvasOverview.vue'))
const MoveTopicDialog = defineAsyncComponent(() => import('./MoveTopicDialog.vue'))
const DeleteTopicDialog = defineAsyncComponent(() => import('./DeleteTopicDialog.vue'))
const EdgePopover = defineAsyncComponent(() => import('./EdgePopover.vue'))

const { ctrl } = defineProps<{ ctrl: MindController }>()
const s = ctrl.state
const hideLeaving = (el: Element) => el.setAttribute('aria-hidden', 'true')
</script>

<template>
  <Transition name="overview-panel" @before-leave="el => el.setAttribute('inert', '')">
    <CanvasOverview v-if="s.overviewOpen.value" :scene="s.scene.value" :frame="s.camera.frame.value"
      :origin="s.camera.origin.value" :zoom="s.camera.zoom.value" :extent="s.camera.extent.value" :theme="s.props.theme"
      @pan="s.camera.panTo" @close="ctrl.closeOverview" />
  </Transition>
  <Transition name="task-menu" @before-leave="hideLeaving">
    <component :is="s.menuContent.value" v-if="s.menuAnchor.value && s.activeTopic.value" :key="String(s.menuAnchor.value.statusOnly)"
      :anchor="s.menuAnchor.value" :topic="s.activeTopic.value" :graph="s.base.value" :focused-task="s.props.branch"
      :reviewing="s.reviewing.value" :branches="ctrl.moveRoots().length" :changing="s.props.changing"
      :inherited="ctrl.inherited()" :can-fold-completed="ctrl.canFoldCompleted()"
      @details="ctrl.showDetails" @locate="(id: number) => ctrl.menuEmit('locateInDiagram', id)"
      @review-branch="(id: number) => ctrl.menuEmit('reviewBranch', id)"
      @return-to-diagram="s.closeMenu(); s.emit('toggleTerminals')" @move="ctrl.openMove" @status="ctrl.setStatus"
      @marks="ctrl.menuMarks" @fold-completed="ctrl.foldCompleted()" @add="ctrl.start" @rename="ctrl.rename()"
      @focus-branch="ctrl.focusBranch" @copy="ctrl.copyBranch" @copy-link="ctrl.copyDeepLink" @clone="ctrl.cloneBranch"
      @edit-project="(id: number) => ctrl.menuEmit('editProject', id)" @close="ctrl.closeActions"
      @delete="(task: Task) => { s.pendingDeletion.value = task; s.error.value = ''; s.closeMenu() }" />
  </Transition>
  <Transition name="task-menu" @before-leave="hideLeaving">
    <component :is="s.markContent.value" v-if="s.markAnchor.value && s.activeTask.value"
      :anchor="s.markAnchor.value" :task="s.activeTask.value" :changing="s.props.changing"
      @marks="(task: Task, marks: TaskMarks) => s.emit('marks', task, marks)" @close="ctrl.closeActions" />
  </Transition>
  <Transition name="task-menu" @before-leave="hideLeaving">
    <EdgePopover v-if="s.edgePopover.value" :edge="s.edgePopover.value" :busy="s.busy.value || s.props.changing"
      @close="ctrl.closeEdgePopover" @jump="ctrl.jumpToEdgeTask" @remove="ctrl.removeEdgeDependency" />
  </Transition>
  <ShortcutGuideDialog v-if="s.help.value" :layout="s.props.layout" @close="ctrl.closeHelp" />
  <MoveTopicDialog v-if="s.chooser.value" :roots="s.chooser.value.roots" :graph="ctrl.moveGraph()"
    :busy="s.busy.value" :error="s.error.value"
    @move="target => s.chooser.value && ctrl.move(s.chooser.value.task, target, s.chooser.value.roots)"
    @close="s.chooser.value = undefined; s.error.value = ''; ctrl.closeActions()" />
  <DeleteTopicDialog v-else-if="s.pendingDeletion.value" :busy="s.busy.value" :task="s.pendingDeletion.value"
    :tasks="s.props.tasks" :write-task="s.props.writeTask" :refresh="s.props.refresh"
    @update:busy="v => { s.busy.value = v }" @deleted="ctrl.deletedTopic" @close="ctrl.cancelDeletion" />
</template>
