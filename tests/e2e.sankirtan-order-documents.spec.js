import { expect, request } from '@playwright/test'
import { test, loginAsReal, API } from './e2e.fixtures.js'

// Requires goloka's order documents routes.

const SHOTS = process.env.ORDER_SHOTS || ''
const PNG = { name: 'transport1.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') }
const PDF = { name: 'BBT invoice.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n') }

test.describe('e2e: order documents', () => {
  test('record the invoice, transport and customs papers of an order', async ({ page }) => {
    test.setTimeout(90_000)
    const token = await loginAsReal(page, 'admin')
    const ctx = await request.newContext({ baseURL: API, extraHTTPHeaders: { Authorization: `Bearer ${token}` } })
    const book = await (await ctx.post('/api/sankirtan/books', { data: {
      title: `E2E Docs ${Date.now()}`, category: 'S3', language: 'English', pages: 100, cost_cents: 400, retail_price_cents: 1000, stock: 0,
    } })).json()
    // Only one draft may exist: retry while a parallel test holds it.
    let order
    await expect(async () => {
      const res = await ctx.post('/api/sankirtan/orders', { data: { items: [{ book_id: book.id, boxes: 1 }] } })
      expect(res.status()).toBe(201)
      order = await res.json()
    }).toPass({ timeout: 30_000 })
    await ctx.post(`/api/sankirtan/orders/${order.id}/status`, { data: { status: 'active' } })

    await page.goto('/app/sankirtan/?tab=order')
    const card = page.locator('.order-list .card', { hasText: `Order #${order.id}` })
    await card.getByRole('button', { name: 'Costs' }).click()

    // The book list carries the prices: the books are not listed a second time.
    await expect(card.locator('.order-table td.px', { hasText: 'Not linked to the BBT price list' })).toBeVisible({ timeout: 15_000 })
    await expect(card.locator('.cost-table')).toBeHidden()

    // Dropping a file on a card reads it and saves it (the read is stubbed: the sandbox has no Claude key).
    let answer = { json: {} }
    await page.route('**/api/sankirtan/order-documents/read', route => route.fulfill(answer))
    const box = label => card.locator('.doc-card', { hasText: label })
    const drop = async (label, name, json) => {
      answer = { json }
      await box(label).locator('input[type=file]').setInputFiles(name.endsWith('.png') ? PNG : { ...PDF, name })
      await expect(box(label).locator('.doc-list li', { hasText: json.reference })).toBeVisible({ timeout: 15_000 })
    }
    await drop('Customs clearance', '00055001-01.pdf', { kind: 'customs', amount_cents: 11584, date: '2026-10-22', reference: '00055001-01', note: 'Brokerage fee' })
    await drop('BBT invoice', 'BBT invoice.pdf', { kind: 'bbt_invoice', amount_cents: 643670, date: '2026-09-16', reference: '20260824' })
    await drop('Transportation', 'transport1.png', { kind: 'transport', amount_cents: 100000, date: '2026-10-07', reference: '1642-5541', company: 'Livingston International' })

    // A paper that could not be read is kept as proof and opens for typing.
    answer = { status: 503, json: { error: 'no key' } }
    await box('Customs clearance').locator('input[type=file]').setInputFiles({ ...PDF, name: 'report349534.pdf' })
    const amount = box('Customs clearance').getByLabel('Total paid (CAD)').filter({ visible: true })
    await amount.fill('459.32', { timeout: 15_000 })
    await box('Customs clearance').getByLabel('Invoice or receipt number').filter({ visible: true }).fill('00055001-02')
    await box('Customs clearance').getByRole('button', { name: 'Save' }).click()

    // Each card totals its papers; the invoice also shows in CAD at today's rate.
    await expect(box('Customs clearance').locator('.doc-total')).toHaveText('CA$575.16', { timeout: 15_000 })
    await expect(box('Transportation').locator('.doc-total')).toHaveText('CA$1000.00')
    await expect(box('BBT invoice').locator('.doc-total')).toHaveText('US$6436.70')
    if (SHOTS) await card.screenshot({ path: `${SHOTS}/order-documents.png` })

    // Open shows the attached file in a new tab (a picture: headless Chrome downloads PDFs instead).
    const [tab] = await Promise.all([
      page.waitForEvent('popup'),
      box('Transportation').getByRole('button', { name: 'Open transport1.png' }).click(),
    ])
    await expect.poll(() => tab.url(), { timeout: 15_000 }).toMatch(/^blob:/)
    await tab.close()

    // The tile carries the same totals, and folds.
    await expect(card.locator('.order-sum')).toContainText('BBT invoice US$6436.70')
    await expect(card.locator('.order-sum')).toContainText('Transport CA$1000.00 (Livingston International) · Customs CA$575.16')
    // …also straight from the orders list, before the Costs panel is opened.
    await page.reload()
    await expect(card.locator('.order-sum')).toContainText('Transport CA$1000.00 (Livingston International)', { timeout: 15_000 })
    await card.getByRole('button', { name: 'Costs' }).click()
    await card.getByRole('button', { name: `Shorten order ${order.id}` }).click()
    await expect(card.locator('.order-table')).toHaveCount(0)
    await expect(card.locator('.order-costs')).toHaveCount(0)
    if (SHOTS) await card.screenshot({ path: `${SHOTS}/order-folded.png` })
    await card.getByRole('button', { name: `Expand order ${order.id}` }).click()
    await expect(card.locator('.order-table')).toBeVisible()
    await card.getByRole('button', { name: 'Costs' }).click()
    await expect(card.locator('.doc-cards')).toBeVisible({ timeout: 15_000 })

    // Removing one takes its amount back out.
    await box('Customs clearance').getByRole('button', { name: 'Edit document 00055001-01' }).click()
    const remove = box('Customs clearance').getByRole('button', { name: /remove/i }).filter({ visible: true })
    await remove.click()
    await remove.click()
    await expect(box('Customs clearance').locator('.doc-total')).toHaveText('CA$459.32', { timeout: 15_000 })

    if (SHOTS) {
      await page.setViewportSize({ width: 390, height: 844 })
      await card.screenshot({ path: `${SHOTS}/order-documents-phone.png` })
    }
    const costs = await (await ctx.get(`/api/sankirtan/orders/${order.id}/costs`)).json()
    expect(costs.documents).toHaveLength(3)
    expect(costs.invoice_usd_cents).toBe(643670)
  })
})
