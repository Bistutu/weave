import { expect, openMap, requestJSON, test } from './fixture'
import type { Snapshot } from '../web/src/model'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

test('clicking a dependency curve opens EdgePopover, supports jumping to tasks, 1-click remove, and Cmd/Ctrl+Z undo', async ({ app, page, request }) => {
  await openMap(page, app, '?project=1')

  const fromCard = page.locator('[data-task="2"]')
  const toCard = page.locator('[data-task="3"]')
  await expect(fromCard).toBeVisible()
  await expect(toCard).toBeVisible()
  await expect(toCard).toHaveAttribute('data-state', 'blocked')

  const fromBox = (await fromCard.boundingBox())!
  const toBox = (await toCard.boundingBox())!
  // Target the exposed dependency curve segment clear of task 2's fold button
  const edgeX = toBox.x - 14
  const edgeY = (fromBox.y + fromBox.height / 2 + toBox.y + toBox.height / 2) / 2

  // Hovering the dependency edge updates hover state to show pointer cursor
  await page.mouse.move(edgeX, edgeY)
  await expect.poll(async () => {
    await page.mouse.move(edgeX - 1, edgeY)
    return page.getByTestId('mind-scroll').getAttribute('data-edge-hover')
  }).toBe('true')

  // Clicking the dependency curve opens the floating EdgePopover
  await page.mouse.click(edgeX, edgeY)
  const popover = page.getByTestId('edge-popover')
  await expect(popover).toBeVisible()
  await expect(popover.getByTestId('edge-kind-badge')).toHaveText('阻塞')
  await expect(popover.getByTestId('edge-jump-from')).toContainText('实现浏览器翻译入口')
  await expect(popover.getByTestId('edge-jump-to')).toContainText('截图复评与验收')

  // Quick jump to prerequisite task selects it and closes popover
  await popover.getByTestId('edge-jump-from').click()
  await expect(popover).toHaveCount(0)
  await expect(fromCard).toHaveAttribute('aria-selected', 'true')

  // Re-open popover on the same curve and remove the dependency in 1 click
  await page.mouse.click(edgeX, edgeY)
  await expect(popover).toBeVisible()
  await popover.getByTestId('edge-remove-btn').click()
  await expect(popover).toHaveCount(0)

  // Verify backend & UI updated (task 3 is no longer blocked by task 2)
  await expect.poll(async () => {
    const snap = await requestJSON<Snapshot>(request, app, '/api/workspace')
    return snap.tasks.find(task => task.id === 3)?.dependsOn
  }).toEqual([])
  await expect(toCard).toHaveAttribute('data-state', 'todo')

  // Standard Cmd/Ctrl+Z undo restores the removed dependency
  await page.keyboard.press(`${mod}+z`)
  await expect.poll(async () => {
    const snap = await requestJSON<Snapshot>(request, app, '/api/workspace')
    return snap.tasks.find(task => task.id === 3)?.dependsOn
  }).toEqual([2])
  await expect(toCard).toHaveAttribute('data-state', 'blocked')
})

test('EdgePopover renders cleanly in English with zero untranslated CJK', async ({ app, page }) => {
  await openMap(page, app, '?project=1')
  await page.keyboard.press(`${mod}+,`)
  const settings = page.getByRole('dialog', { name: '设置' })
  await settings.getByLabel('界面语言').selectOption('en')
  await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Done' }).click()

  const fromBox = (await page.locator('[data-task="2"]').boundingBox())!
  const toBox = (await page.locator('[data-task="3"]').boundingBox())!
  const edgeX = toBox.x - 14
  const edgeY = (fromBox.y + fromBox.height / 2 + toBox.y + toBox.height / 2) / 2

  await page.mouse.click(edgeX, edgeY)
  const popover = page.getByTestId('edge-popover')
  await expect(popover).toBeVisible()
  await expect(popover.getByTestId('edge-kind-badge')).toHaveText('Blocks')
  await expect(popover.getByTestId('edge-remove-btn')).toContainText('Remove dependency')

  const uiCjk = await popover.evaluate(el => {
    const texts: string[] = []
    for (const node of el.querySelectorAll('.edge-kind-badge, .edge-state-tag, .edge-task-role, .edge-remove-btn')) {
      const txt = node.textContent ?? ''
      if (/[\u4e00-\u9fff]/.test(txt)) texts.push(txt)
    }
    return texts
  })
  expect(uiCjk).toEqual([])

  await page.keyboard.press('Escape')
  await expect(popover).toHaveCount(0)
})
