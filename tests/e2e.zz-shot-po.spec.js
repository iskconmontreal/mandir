import { expect, request } from '@playwright/test'
import { test, loginAsReal, API } from './e2e.fixtures.js'
const SP = '/private/tmp/claude-501/s/446736348940/scratchpad/'
let n = 0
const ref = () => 'PO-SHOT' + (n++) + Math.floor(Math.random() * 900 + 100)
async function call(token, method, path, body) {
  const ctx = await request.newContext()
  const res = await ctx.fetch(`${API}${path}`, { method, data: body, headers: { Authorization: 'Bearer ' + token } })
  expect(res.ok(), await res.text()).toBeTruthy()
  const out = await res.json(); await ctx.dispose(); return out
}
test('shots', async ({ page }) => {
  const token = await loginAsReal(page, 'admin')
  const mk = async (title, category, language, goal) => {
    const b = await call(token, 'POST', '/api/sankirtan/books', { title, category, language, retail_price_cents: 1299, stock: 0 })
    await call(token, 'PATCH', `/api/sankirtan/books/${b.id}`, { preorder_open: true, preorder_goal: goal })
    return b
  }
  const po = (book, qty, name, status) => call(token, 'PUT', `/api/sankirtan/preorders/${ref()}`, { book_id: book.id, qty, unit_cents: 1299, deposit_cents: Math.round(qty * 1299 * .3), buyer: { name, email: 'x@example.com' }, occurred_at: '2026-12-1' + qty })
  const gita = await mk('Bhagavad-gītā telle qu’elle est', 'H2', 'French', 15)
  for (const [q, nm] of [[2, 'Marie Tremblay'], [1, 'Jean Roy'], [3, 'Anne Gagnon'], [1, 'Luc Côté'], [2, 'Sophie Morin'], [2, 'Paul Girard']]) await po(gita, q, nm)
  const sb = await mk('Śrīmad-Bhāgavatam, Chant 1', 'S2', 'French', 10)
  for (const [q, nm] of [[4, 'Rāma Dāsa'], [3, 'Kṛṣṇa Priyā'], [2, 'Hari Dāsa'], [2, 'Govinda']]) await po(sb, q, nm)
  const nod = await mk('Le nectar de la dévotion', 'S2', 'French', 0)
  for (const [q, nm] of [[1, 'Claire Lavoie'], [2, 'Marc Pelletier']]) await po(nod, q, nm)
  await mk('La science de la réalisation spirituelle', 'S2', 'French', 12)
  await page.setViewportSize({ width: 1280, height: 1000 })
  await page.goto('/app/sankirtan/?tab=preorders')
  await expect(page.locator('.po-gauge-card').first()).toBeVisible({ timeout: 15000 })
  await page.waitForTimeout(1200)
  await page.screenshot({ path: SP + 'mandir-preorders-overview-desk.png', fullPage: false })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(800)
  await page.screenshot({ path: SP + 'mandir-preorders-overview-phone.png', fullPage: true })
  await page.setViewportSize({ width: 1280, height: 1000 })
  await page.locator('.po-gauge-card', { hasText: 'Chant 1' }).getByRole('button', { name: /Goal:/ }).click()
  await page.waitForTimeout(300)
  await page.locator('.po-overview').screenshot({ path: SP + 'mandir-preorders-goal-edit.png' })
})
