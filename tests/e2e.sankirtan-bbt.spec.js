import { expect, request } from '@playwright/test'
import { test, loginAsReal, API } from './e2e.fixtures.js'

// Requires goloka's BBT price list, order costs and apply-prices routes.

const SHOTS = process.env.BBT_SHOTS || ''

test.describe('e2e: BBT price list and order costs', () => {
  test('import the list, link a book, cost an order, apply a price', async ({ page }) => {
    test.setTimeout(120_000)
    const token = await loginAsReal(page, 'admin')
    const ctx = await request.newContext({ baseURL: API, extraHTTPHeaders: { Authorization: `Bearer ${token}` } })
    const title = `E2E Gita ${Date.now()}`

    // 1. Import the PDF: preview first, then make it current.
    await page.goto('/app/sankirtan/?tab=bbt')
    await page.setInputFiles('#bbt-pdf-input', 'assets/bbt-price-list.pdf')
    await expect(page.locator('.bbt-preview')).toContainText('titles read', { timeout: 30_000 })
    await page.getByRole('button', { name: 'Make this the current list' }).click()
    await expect(page.locator('.bbt-preview')).toBeHidden({ timeout: 15_000 })

    await page.getByLabel('Search the BBT list').fill('bhagavad soft')
    const row = page.locator('.bbt-table tbody tr').filter({ has: page.locator('.bbt-code', { hasText: /^BGS$/ }) })
    await expect(row).toContainText('US$2.85')
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/bbt-list.png`, fullPage: true })

    // Language and cover filters read the title; the PDF itself opens from the list.
    await page.getByLabel('Search the BBT list').fill('')
    await expect(page.getByLabel('Language').locator('option')).toHaveCount(20)
    await page.getByLabel('Language').selectOption('Spanish')
    await page.getByLabel('Cover', { exact: true }).selectOption('Hard')
    const rows = page.locator('.bbt-table tbody tr')
    await expect(rows).toHaveCount(1)
    await expect(rows.locator('.bbt-code')).toHaveText('SPBGH')
    await page.getByLabel('Language').selectOption('')
    await page.getByLabel('Cover', { exact: true }).selectOption('')
    await expect(page.getByRole('link', { name: 'Open PDF' })).toHaveAttribute('href', '/assets/bbt-price-list.pdf')

    // 2. A catalog book linked to BGS shows its BBT price in the book form.
    const book = await (await ctx.post('/api/sankirtan/books', { data: {
      title, category: 'S3', language: 'English', pages: 900, cost_cents: 400, retail_price_cents: 1000, stock: 40, bbt_code: 'BGS',
    } })).json()
    expect(book.bbt_code).toBe('BGS')

    await page.goto('/app/sankirtan/?tab=catalog')
    await page.getByPlaceholder('Search title…').fill(title)
    await page.locator('.book-card', { hasText: title }).getByRole('button', { name: 'Edit' }).click()
    await expect(page.locator('#bk-bbt')).toHaveValue('BGS')
    await expect(page.locator('.modal')).toContainText('24 per box')
    await page.locator('.modal-close').click()

    // 3. An active order: record what it cost.
    const order = await (await ctx.post('/api/sankirtan/orders', { data: { items: [{ book_id: book.id, boxes: 2 }] } })).json()
    await ctx.post(`/api/sankirtan/orders/${order.id}/status`, { data: { status: 'active' } })

    await page.goto('/app/sankirtan/?tab=order')
    const card = page.locator('.order-list .card', { hasText: `Order #${order.id}` })
    await card.getByRole('button', { name: 'Costs' }).click()
    await expect(card.locator('.cost-table')).toContainText('US$2.85')
    await card.getByLabel('Rate, 1 USD in CAD').fill('1.40')
    await card.getByLabel('Rate, 1 USD in CAD').blur()
    await expect(page.locator('.toast', { hasText: 'Rate saved' })).toBeVisible({ timeout: 15_000 })
    await expect(card.locator('.cost-table')).toContainText('CA$3.99')

    // 4. Receive: books per box comes from the BBT list; no price changes by itself.
    await card.getByRole('button', { name: 'Complete', exact: true }).click()
    await expect(card.locator('.order-recv input[placeholder="?"]')).toHaveValue('24')
    await card.getByRole('button', { name: 'Complete & update stock' }).click()

    const done = page.locator('.order-list .card', { hasText: `Order #${order.id}` })
    await expect(done).toContainText('48 books received', { timeout: 15_000 })
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/order-costs.png`, fullPage: true })
    const before = (await (await ctx.get('/api/sankirtan/books')).json()).find(b => b.id === book.id)
    expect(before.stock).toBe(88)
    expect(before.cost_cents).toBe(400)

    // 5. One button puts the cost with transport and customs in the catalog; retail stays.
    await ctx.post(`/api/sankirtan/orders/${order.id}/documents`, { data: { kind: 'transport', amount_cents: 1915 } })
    await page.reload()
    await done.getByRole('button', { name: 'Costs' }).click()
    await expect(done).toContainText('add 10% to the BBT price', { timeout: 15_000 })
    const apply = done.getByRole('button', { name: /cost prices in the catalog/ })
    await apply.click()
    await apply.click()
    await expect(page.locator('.toast', { hasText: 'Cost price updated for 1 book' })).toBeVisible({ timeout: 15_000 })
    const after = (await (await ctx.get('/api/sankirtan/books')).json()).find(b => b.id === book.id)
    expect(after.cost_cents).toBe(439)
    expect(after.retail_price_cents).toBe(before.retail_price_cents)

    await ctx.dispose()
  })
})
