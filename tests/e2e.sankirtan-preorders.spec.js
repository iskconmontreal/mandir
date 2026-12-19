import { expect, request } from '@playwright/test'
import { test, loginAsReal, API } from './e2e.fixtures.js'

// Requires goloka's /api/sankirtan/preorders routes (the website's deposits).

const ref = () => 'PO-' + Array.from({ length: 6 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 31)]).join('')

async function call(token, method, path, body) {
  const ctx = await request.newContext()
  const res = await ctx.fetch(`${API}${path}`, { method, data: body, headers: { Authorization: 'Bearer ' + token } })
  expect(res.ok(), await res.text()).toBeTruthy()
  const out = await res.json()
  await ctx.dispose()
  return out
}

test.describe('e2e: sankirtan pre-orders', () => {
  test('tell the buyers it arrived, record one paid at the temple, cancel one', async ({ page }) => {
    const token = await loginAsReal(page, 'admin')
    const title = `E2E Premier Chant ${Date.now()}`
    const book = await call(token, 'POST', '/api/sankirtan/books', { title, category: 'H2', language: 'French', retail_price_cents: 1299, stock: 0 })
    const a = ref(), b = ref(), name = `E2E Buyer ${Date.now()}`
    await call(token, 'PUT', `/api/sankirtan/preorders/${a}`, {
      book_id: book.id, qty: 2, unit_cents: 1299, deposit_cents: 779, lang: 'fr', occurred_at: '2026-12-19',
      buyer: { name, email: 'buyer@example.com', phone: '514 555 0100' }, pay_url: `https://iskconmontrealsankirtan.com/fr/preorder/${a}`,
    })
    await call(token, 'PUT', `/api/sankirtan/preorders/${b}`, { book_id: book.id, qty: 1, unit_cents: 1299, deposit_cents: 390, buyer: { name: 'No Mail' } })

    await page.goto('/app/sankirtan/?tab=preorders')
    const card = page.locator('.preorder-card', { hasText: title })
    await expect(card).toBeVisible({ timeout: 15_000 })
    await expect(card).toContainText('3 copies reserved')
    const row = card.locator('.preorder-row', { hasText: name })
    await expect(row).toContainText('Reserved')
    await expect(row).toContainText('$18.19')   // rest: 2 × 12,99 − 7,79

    // the overview gauge: no goal yet, then 3 of 5, then reached (green)
    const gauge = page.locator('.po-gauge-card', { hasText: title })
    await expect(gauge).toContainText('copies reserved')
    await expect(gauge.locator('.po-big')).toHaveText('3')
    await gauge.getByRole('button', { name: 'Set a goal' }).click()
    await gauge.locator('input[type=number]').fill('5')
    await gauge.getByRole('button', { name: 'Save' }).click()
    await expect(gauge).toContainText('of 5 copies', { timeout: 15_000 })
    await expect(gauge).toContainText('60 % of the goal · 2 more to go')
    await expect(gauge).not.toHaveClass(/is-reached/)
    await gauge.getByRole('button', { name: /Goal: 5 copies/ }).click()
    await gauge.locator('input[type=number]').fill('3')
    await gauge.getByRole('button', { name: 'Save' }).click()
    await expect(gauge).toContainText('Goal reached — time to order', { timeout: 15_000 })
    await expect(gauge).toHaveClass(/is-reached/)
    await expect(gauge.locator('.po-fill')).toHaveCSS('stroke', 'rgb(58, 158, 110)')
    await expect(gauge).toContainText('2 people waiting')
    await expect(gauge).toContainText('Deposits $11.69')

    // "Books arrived": the buyer with an email is told
    await card.getByRole('button', { name: 'Books arrived — tell everyone' }).click()
    await expect(card).toContainText('Email 2 people')
    await card.getByRole('button', { name: 'Yes, send' }).click()
    await expect(row).toContainText('Told it arrived', { timeout: 15_000 })

    // paid at the temple: the sale is recorded, the row is done
    await row.getByRole('button', { name: 'Paid at the temple' }).click()
    await row.locator('select').selectOption('Cash')
    await row.getByRole('button', { name: 'Record the sale' }).click()
    await expect(row).toHaveCount(0, { timeout: 15_000 })
    await card.getByRole('button', { name: /Show done \(1\)/ }).click()
    await expect(card.locator('.preorder-row', { hasText: name })).toContainText('Paid · Cash')

    // the other one is cancelled
    const other = card.locator('.preorder-row', { hasText: 'No Mail' })
    await other.getByRole('button', { name: 'Cancel' }).click()
    await other.getByRole('button', { name: 'Yes, cancel' }).click()
    await expect(card).toContainText('Nothing open', { timeout: 15_000 })
  })

  test('catalog: a book is opened for pre-order with a goal', async ({ page }) => {
    const token = await loginAsReal(page, 'admin')
    const title = `E2E Cat PO ${Date.now()}`
    const book = await call(token, 'POST', '/api/sankirtan/books', { title, category: 'H2', language: 'French', retail_price_cents: 1299, stock: 0 })
    await page.goto('/app/sankirtan/?tab=catalog')
    const card = page.locator('.book-card', { hasText: title })
    await expect(card).toBeVisible({ timeout: 15_000 })
    await card.getByRole('button', { name: 'Edit' }).click()
    await page.locator('label', { hasText: 'Open for pre-order' }).click()
    await page.locator('#bk-po-goal').fill('15')
    await page.getByRole('button', { name: 'Save Changes' }).click()
    await expect(card).toContainText('Pre-order open', { timeout: 15_000 })
    const books = await call(token, 'GET', '/api/sankirtan/books')
    const saved = books.find(b => b.id === book.id)
    expect(saved.preorder_open).toBe(true)
    expect(saved.preorder_goal).toBe(15)

    // the book shows in the Pre-orders overview with its goal, even with nobody yet
    await page.goto('/app/sankirtan/?tab=preorders')
    const gauge = page.locator('.po-gauge-card', { hasText: title })
    await expect(gauge).toContainText('of 15 copies', { timeout: 15_000 })
    await expect(gauge.locator('.po-big')).toHaveText('0')
  })
})
