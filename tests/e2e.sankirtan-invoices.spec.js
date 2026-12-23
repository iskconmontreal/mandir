import { expect, request } from '@playwright/test'
import { test, loginAsReal, API } from './e2e.fixtures.js'
import { readFileSync } from 'node:fs'

// Requires goloka's /api/sankirtan/invoices routes.

async function call(token, method, path, body) {
  const ctx = await request.newContext()
  const res = await ctx.fetch(`${API}${path}`, { method, data: body, headers: { Authorization: 'Bearer ' + token } })
  expect(res.ok(), await res.text()).toBeTruthy()
  const out = await res.json()
  await ctx.dispose()
  return out
}

test('e2e: an invoice for boxes of books, then its files, status and template', async ({ page }) => {
  page.setDefaultTimeout(10_000)
  const token = await loginAsReal(page, 'admin')
  const stamp = Date.now(), title = `E2E Gita ${stamp}`, client = `ISKCON Ottawa ${stamp}`
  const book = await call(token, 'POST', '/api/sankirtan/books', { title, category: 'H4', language: 'Bengali', retail_price_cents: 2000, cost_cents: 733, stock: 0 })
  // An order on its way: 24 books a box, US$5.20 at 1.40, 10 % of fees → $8.01, + 20 % → $9.61
  const order = await call(token, 'POST', '/api/sankirtan/orders', { items: [{ book_id: book.id, boxes: 10, unit_usd_cents: 520 }] })
  await call(token, 'POST', `/api/sankirtan/orders/${order.id}/status`, { status: 'active' })
  await call(token, 'POST', `/api/sankirtan/orders/${order.id}/receive`, { items: [{ book_id: book.id, boxes_received: 10, books_per_box: 24 }] })
  await call(token, 'PUT', `/api/sankirtan/orders/${order.id}/costs`, { invoice_usd_cents: 124800, usd_cad_rate: 1.4, transport_cad_cents: 10000, other_fees_cad_cents: 7472 })

  await page.goto('/app/sankirtan/?tab=invoices')
  await page.getByRole('button', { name: 'New invoice' }).click()
  const form = page.getByTestId('invoice-modal')
  await form.getByLabel('Bill to').fill(client)
  await form.getByLabel('Address').fill('212 Somerset St E, Ottawa')
  await form.getByLabel('Email / phone').fill('ottawa@example.com')
  await form.getByLabel('Add a book').fill(`${stamp} bengali`)
  await form.locator('.autocomplete-item').first().click()
  await expect(form.getByLabel('Price')).toHaveValue('9.61')
  await expect(form.locator('.inv-why')).toHaveText(`Cost $8.01 + 20% = $9.61 · with transport and customs (order ${order.id})`)
  await form.getByLabel('Boxes').fill('3')
  await expect(form.getByLabel('Quantity')).toHaveValue('72')
  await expect(form.getByLabel('Description')).toHaveValue(`${title} (Bengali, hard cover) — 3 boxes of 24`)
  await form.getByRole('button', { name: /Something else/ }).click()
  await form.getByLabel('Description').nth(1).fill('Delivery')
  await form.getByLabel('Price').nth(1).fill('10,50')
  await expect(form.locator('.inv-sum')).toContainText('$702.42')
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/form.png` })
  await form.getByRole('button', { name: 'Save invoice' }).click()

  const row = page.locator('.inv-row', { hasText: client })
  await expect(row).toContainText('$702.42', { timeout: 15_000 })
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/list.png` })
  const [excel] = await Promise.all([page.waitForEvent('download'), row.getByRole('button', { name: 'Excel' }).click()])
  expect(readFileSync(await excel.path()).subarray(0, 2).toString()).toBe('PK')
  const [pdf] = await Promise.all([page.waitForResponse(r => r.url().endsWith('/pdf')), row.getByRole('button', { name: 'PDF' }).click()])
  expect(pdf.headers()['content-type']).toBe('application/pdf')

  // Edited, then a second one for the same client starts from what is known.
  await row.getByRole('button', { name: 'Edit' }).click()
  await expect(form.locator('.inv-why').first()).toContainText('+ 20% = $9.61')   // not marked up twice
  await expect(form.getByLabel('Price').first()).toHaveValue('9.61')
  await form.getByLabel('Remove line').nth(1).click()
  await form.getByRole('button', { name: 'Save invoice' }).click()
  await expect(row).toContainText('$691.92', { timeout: 15_000 })
  await page.getByRole('button', { name: 'New invoice' }).click()
  await expect(form.locator('.inv-line')).toHaveCount(0)
  await form.getByLabel('Bill to').fill(client)
  await expect(form.getByLabel('Address')).toHaveValue('212 Somerset St E, Ottawa')
  await form.getByRole('button', { name: 'Save invoice' }).click()
  await expect(form.getByRole('alert')).toContainText('Add at least one line')
  await form.getByRole('button', { name: 'Close' }).click()

  // Status in one tap; a sent invoice can be cancelled and restored.
  const step = name => row.getByRole('button', { name, exact: true })
  await expect(step('Draft')).toHaveAttribute('aria-pressed', 'true')
  await step('Sent').click()
  await expect(step('Sent')).toHaveAttribute('aria-pressed', 'true')
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/status.png` })
  await step('Cancel').click()
  await expect(row).toContainText('Cancelled')
  await step('Restore').click()
  await expect(step('Draft')).toHaveAttribute('aria-pressed', 'true')
  await step('Paid').click()
  await expect(row).toContainText('Paid on', { timeout: 15_000 })
  await expect(row.getByRole('button', { name: 'Edit' })).toHaveCount(0)

  // The template: a wrong file is refused, a good one replaces it.
  const tpl = page.locator('.inv-template')
  await expect(tpl).toContainText('the original')
  await tpl.locator('input[type=file]').setInputFiles({ name: 'wrong.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from('no') })
  await expect(page.getByText('Template not replaced').first()).toBeVisible({ timeout: 15_000 })
  await tpl.locator('input[type=file]').setInputFiles({ name: 'New.xltx', mimeType: 'application/octet-stream', buffer: readFileSync('../goloka/internal/invoice/assets/template.xltx') })
  await expect(tpl).toContainText('New.xltx', { timeout: 15_000 })
  await tpl.getByRole('button', { name: 'Back to the original' }).click()
  await expect(tpl).toContainText('the original', { timeout: 15_000 })

  // The same by drag and drop, anywhere on the card.
  const drag = (name, bytes) => page.evaluateHandle(([name, bytes]) => {
    const dt = new DataTransfer()
    dt.items.add(new File([new Uint8Array(bytes)], name))
    return dt
  }, [name, bytes])
  const zone = tpl.locator('.inv-drop')
  await tpl.dispatchEvent('drop', { dataTransfer: await drag('photo.png', [1]) })
  await expect(page.getByText('This is not an Excel file').first()).toBeVisible()
  const good = await drag('Dropped.xltx', [...readFileSync('../goloka/internal/invoice/assets/template.xltx')])
  await zone.dispatchEvent('dragover', { dataTransfer: good })
  await expect(zone).toContainText('Let go to use this template')
  if (process.env.SHOT) { await zone.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.SHOT}/drop-over.png` }) }
  await zone.dispatchEvent('drop', { dataTransfer: good })
  await expect(tpl).toContainText('Dropped.xltx', { timeout: 15_000 })
  await expect(zone).toContainText('Drop a new Excel template here')
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/drop.png` })
  await tpl.getByRole('button', { name: 'Back to the original' }).click()
  await expect(tpl).toContainText('the original', { timeout: 15_000 })

  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  if (process.env.SHOT) {
    await page.waitForTimeout(6000)   // toasts gone
    await page.screenshot({ path: `${process.env.SHOT}/phone-list.png` })
    await page.getByRole('button', { name: 'Copy' }).first().click()
    await page.screenshot({ path: `${process.env.SHOT}/phone.png` })
  }
})

test('e2e: every Sankirtan tab is visible, counters included', async ({ page }) => {
  await loginAsReal(page, 'admin')
  await page.goto('/app/sankirtan/?tab=sessions')
  const bar = page.locator('sankirtan-tab-bar .pill-tabs')
  await expect(bar).toBeVisible({ timeout: 15_000 })
  await page.evaluate(() => {
    const el = document.querySelector('sankirtan-tab-bar')
    el.donationcount = 13; el.preordercount = 12; el.ordercount = 11
  })
  await expect(bar.locator('.pill-count')).toHaveCount(3)
  for (const width of [1280, 820]) {
    await page.setViewportSize({ width, height: 800 })
    const cut = await bar.evaluate(b => {
      const r = b.getBoundingClientRect()
      return [...b.querySelectorAll('.pill-tab')].filter(t => t.getBoundingClientRect().right > r.right + 1).map(t => t.textContent)
    })
    expect(cut).toEqual([])
    if (width === 1280) expect((await bar.boundingBox()).height).toBeLessThan(60)   // one row
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/tabs-${width}.png`, clip: { x: 0, y: 0, width, height: 480 } })
  }
})

test('e2e: many books on one invoice, typed one after the other', async ({ page }) => {
  page.setDefaultTimeout(10_000)
  const token = await loginAsReal(page, 'admin')
  const stamp = Date.now(), client = `E2E Many ${stamp}`
  for (const n of ['Alpha', 'Beta', 'Gamma', 'Delta'])
    await call(token, 'POST', '/api/sankirtan/books', { title: `${n} ${stamp}`, category: 'S1', language: 'English', retail_price_cents: 500, cost_cents: 100, stock: 9 })
  await page.goto('/app/sankirtan/?tab=invoices')
  await page.getByRole('button', { name: 'New invoice' }).click()
  const form = page.getByTestId('invoice-modal')
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/empty.png` })
  await form.getByLabel('Bill to').fill(client)
  const find = form.getByLabel('Add a book')
  await find.click()
  for (const n of ['Alpha', 'Beta', 'Gamma', 'Delta']) {
    await expect(find).toBeFocused()
    await page.keyboard.type(`${n} ${stamp}`)
    await expect(form.locator('.autocomplete-item')).toHaveCount(1)
    await page.keyboard.press('Enter')
    await expect(find).toHaveValue('')
  }
  await expect(form.locator('.inv-line')).toHaveCount(4)
  await expect(form).toContainText('4 lines · 4 copies')
  await form.getByLabel('Quantity').nth(2).fill('10')
  await expect(form).toContainText('4 lines · 13 copies')
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/many.png` })
  await form.getByRole('button', { name: 'Save invoice' }).click()
  await expect(page.locator('.inv-row', { hasText: client })).toContainText('$17.55', { timeout: 15_000 })
})

test('e2e: the storage percentage, the book list and typed prices', async ({ page }) => {
  page.setDefaultTimeout(10_000)
  const token = await loginAsReal(page, 'admin')
  const stamp = `st${Date.now()}`   // tests run together can share a time
  const add = (n, cost_cents) => call(token, 'POST', '/api/sankirtan/books', { title: `${n} ${stamp}`, category: 'S1', language: 'French', retail_price_cents: 1500, cost_cents, stock: 9 })
  await add('Aaa', 450); await add('Bbb', 1000); await add('Ccc', 0)
  await page.goto('/app/sankirtan/?tab=invoices')
  await page.getByRole('button', { name: 'New invoice' }).click()
  const form = page.getByTestId('invoice-modal'), find = form.getByLabel('Add a book'), hits = form.locator('.autocomplete-item')
  await find.click()
  expect(await hits.count()).toBeGreaterThanOrEqual(3)   // the whole list, before typing
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/picker.png` })
  await find.fill('no such book')
  await expect(form.getByText('No book matches')).toBeVisible()
  await find.fill(String(stamp))
  await expect(hits).toHaveCount(3)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  const price = form.getByLabel('Price'), why = form.locator('.inv-why')
  await expect(price).toHaveValue('13.50')
  await expect(why).toContainText('+ 35% = $13.50 · catalog cost, transport and customs not known')
  await find.fill(`Aaa ${stamp}`)
  await page.keyboard.press('Enter')
  await expect(price.nth(1)).toHaveValue('6.08')

  // A typed price stays; the others follow the percentage.
  await price.nth(0).fill('11')
  await form.getByLabel('Added for storage').fill('50')   // not for these books
  await expect(price.nth(1)).toHaveValue('6.08')
  await form.getByLabel('Added when transport is not known').fill('10')
  await expect(price.nth(1)).toHaveValue('4.95')
  await expect(price.nth(0)).toHaveValue('11')
  await form.getByRole('button', { name: 'Use cost + 10%: $11.00' }).click()
  await form.getByLabel('Added when transport is not known').fill('')
  await expect(price.nth(0)).toHaveValue('10.00')
  await form.getByRole('button', { name: 'Use retail: $15.00' }).nth(1).click()
  await expect(price.nth(1)).toHaveValue('15.00')

  await find.fill(`Ccc ${stamp}`)
  await page.keyboard.press('Enter')
  await expect(why.nth(2)).toContainText('No cost known')
  await form.getByLabel('Bill to').fill(`E2E Storage ${stamp}`)
  await form.getByRole('button', { name: 'Save invoice' }).click()
  await expect(form.getByRole('alert')).toContainText('Check the price')
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/storage.png` })
})
