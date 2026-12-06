import { expect, request } from '@playwright/test'
import { test, loginAsReal, API } from './e2e.fixtures.js'

// Requires goloka's order documents routes.

const SHOTS = process.env.ORDER_SHOTS || ''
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

    const add = async (kind, amountLabel, amount, date, ref, file) => {
      await card.getByText('Add an invoice or a receipt').click()
      await card.getByLabel('What is it?').selectOption(kind)
      await card.getByLabel(amountLabel, { exact: true }).fill(amount)
      await card.getByLabel('Date on the document').fill(date)
      await card.getByLabel('Invoice or receipt number').fill(ref)
      if (file) await card.getByLabel('File (PDF or picture)').setInputFiles(file)
      await card.getByRole('button', { name: 'Add document' }).click()
      await expect(card.locator('.doc-list li', { hasText: ref })).toBeVisible({ timeout: 15_000 })
    }
    // Choosing the file fills the form from what goloka read (stubbed: the sandbox has no Claude key).
    await page.route('**/api/sankirtan/order-documents/read', route => route.fulfill({ json: {
      kind: 'customs', amount_cents: 11584, date: '2026-10-22', reference: '00055001-01', note: 'Brokerage fee' } }))
    await card.getByText('Add an invoice or a receipt').click()
    await card.getByLabel('File (PDF or picture)').setInputFiles({ ...PDF, name: '00055001-01.pdf' })
    await expect(card.getByLabel('Total paid (CAD)', { exact: true })).toHaveValue('115.84', { timeout: 15_000 })
    await expect(card.getByLabel('What is it?')).toHaveValue('customs')
    await expect(card.getByLabel('Date on the document')).toHaveValue('2026-10-22')
    await expect(card.locator('.doc-add')).toContainText('Check the figures against the paper')
    if (SHOTS) await card.locator('.doc-add').screenshot({ path: `${SHOTS}/order-document-read.png` })
    await card.getByRole('button', { name: 'Add document' }).click()
    await expect(card.locator('.doc-list li', { hasText: '00055001-01' })).toContainText('Brokerage fee', { timeout: 15_000 })
    await page.unroute('**/api/sankirtan/order-documents/read')

    await add('bbt_invoice', 'Total (USD)', '6436.70', '2026-09-16', '20260824', PDF)
    await add('transport', 'Total paid (CAD)', '1000', '2026-10-07', '1642-5541')
    await add('customs', 'Total paid (CAD)', '459.32', '2026-11-26', '00055001-02')

    // The totals follow the documents.
    await expect(card.getByLabel('Invoice total (USD)')).toHaveValue('6436.70')
    await expect(card.getByLabel('Transportation (CAD)')).toHaveValue('1000.00')
    await expect(card.getByLabel('Other fees (CAD)')).toHaveValue('575.16')
    await expect(card.locator('.doc-list li', { hasText: '20260824' })).toContainText('Open BBT invoice.pdf')

    // A paper recorded without its file takes it afterwards.
    const gst = card.locator('.doc-list li', { hasText: '00055001-02' })
    await gst.locator('input[type=file]').setInputFiles({ ...PDF, name: 'report349534.pdf' })
    await expect(gst).toContainText('Open report349534.pdf', { timeout: 15_000 })
    if (SHOTS) await card.screenshot({ path: `${SHOTS}/order-documents.png` })

    // Removing one takes its amount back out.
    const brokerage = card.locator('.doc-list li', { hasText: '00055001-01' })
    await brokerage.getByRole('button', { name: 'Remove this document' }).click()
    await brokerage.getByRole('button', { name: 'Remove this document' }).click()
    await expect(card.getByLabel('Other fees (CAD)')).toHaveValue('459.32', { timeout: 15_000 })

    if (SHOTS) {
      await page.setViewportSize({ width: 390, height: 844 })
      await card.screenshot({ path: `${SHOTS}/order-documents-phone.png` })
    }
    const costs = await (await ctx.get(`/api/sankirtan/orders/${order.id}/costs`)).json()
    expect(costs.documents).toHaveLength(3)
    expect(costs.invoice_usd_cents).toBe(643670)
  })
})
