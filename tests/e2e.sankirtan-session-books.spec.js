import { expect } from '@playwright/test'
import { test, loginAsReal } from './e2e.fixtures.js'

const BOOKS = [
  { id: 1, title: 'Bhagavad-gita', category: 'H', language: 'English', points_per_unit: 2, active: true },
  { id: 2, title: 'Bhagavad-gita', category: 'S', language: 'French', points_per_unit: 2, active: true },
  { id: 3, title: 'Beyond Birth and Death', category: 'S', language: 'French', points_per_unit: 0.25, active: true },
  { id: 4, title: 'A Second Chance', category: 'S', language: 'English', points_per_unit: 0.25, active: true },
]

test('edit session: type in a book row to find a title', async ({ page }) => {
  await loginAsReal(page, 'admin')
  await page.route('**/api/sankirtan/books', route => route.fulfill({ json: BOOKS }))
  await page.route('**/api/sankirtan/sessions?*', route => route.fulfill({ json: [{
    id: 990002, distributor_name: 'E2E Devotee', occurred_at: '2030-09-26T00:00:00Z', location: 'Park',
    total_books: 1, total_points: 2, collected_cents: 0, payments: [], created_at: '2030-09-26T15:00:00Z',
    books: [{ book_id: 1, qty: 1, title_snapshot: 'Bhagavad-gita' }],
  }] }))
  await page.goto('/app/sankirtan/?tab=sessions')

  const card = page.locator('.card', { hasText: 'E2E Devotee' }).first()
  await card.click()
  await card.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.locator('.modal').waitFor()
  const inputs = page.locator('.modal .se-book-input')
  // The book already on the session shows its full label.
  await expect(inputs.nth(0)).toHaveValue('Bhagavad-gita · Hard cover · English · 2 pt')

  // Add book opens the new row's list, ready to type.
  await page.getByRole('button', { name: 'Add book' }).click()
  const list = page.locator('.modal .autocomplete-list:visible')
  await expect(list.locator('.autocomplete-item')).toHaveCount(4)

  await inputs.nth(1).pressSequentially('french')
  await expect(list.locator('.autocomplete-item')).toHaveCount(2)
  await inputs.nth(1).pressSequentially(' gita')
  await expect(list.locator('.autocomplete-item')).toHaveCount(1)
  await expect(list.locator('.autocomplete-item')).toHaveClass(/active/)
  await page.screenshot({ path: process.env.SHOT || 'test-results/session-books.png' })

  // Enter picks the highlighted book without submitting the form.
  await inputs.nth(1).press('Enter')
  await expect(page.locator('.modal')).toBeVisible()
  await expect(inputs.nth(1)).toHaveValue('Bhagavad-gita · Soft cover · French · 2 pt')
  await expect(list).toHaveCount(0)

  // Clicking a book in the list picks it too.
  await inputs.nth(0).click()
  await list.locator('.autocomplete-item', { hasText: 'A Second Chance' }).click()
  await expect(inputs.nth(0)).toHaveValue('A Second Chance · Soft cover · English · 0.25 pt')
})

test('merge sessions: the kept one gets every book and payment, the other is removed', async ({ page }) => {
  await loginAsReal(page, 'admin')
  const A = { id: 990011, distributor_name: 'E2E Devotee', occurred_at: '2030-09-26T00:00:00Z', location: 'Park', note: 'morning',
    total_books: 3, total_points: 4, collected_cents: 1000, sponsored_given: 0, created_at: '2030-09-26T15:00:00Z',
    books: [{ book_id: 1, qty: 2 }, { book_id: 3, qty: 1 }], payments: [{ method: 'Cash', amount_cents: 1000 }] }
  const B = { id: 990012, distributor_name: 'E2E Devotee', occurred_at: '2030-09-26T00:00:00Z', location: 'Park', note: 'evening',
    total_books: 2, total_points: 2.25, collected_cents: 500, sponsored_given: 1, created_at: '2030-09-26T20:00:00Z',
    books: [{ book_id: 1, qty: 1 }, { book_id: 4, qty: 1 }], payments: [{ method: 'Card', amount_cents: 500 }] }
  const calls = []
  await page.route('**/api/sankirtan/books', route => route.fulfill({ json: BOOKS }))
  await page.route('**/api/sankirtan/sessions?*', route => route.fulfill({ json: [A, B] }))
  await page.route(/\/api\/sankirtan\/sessions\/9900\d\d(\/sponsored)?$/, route => {
    const r = route.request(), id = Number(r.url().match(/9900\d\d/)[0])
    calls.push({ method: r.method(), url: r.url().replace(/^.*\/api/, ''), body: r.postDataJSON?.() })
    if (r.method() === 'GET') return route.fulfill({ json: id === A.id ? A : B })
    return route.fulfill({ json: { ok: true, sponsored: true, sponsored_given: 1 } })
  })
  await page.goto('/app/sankirtan/?tab=sessions')

  const boxes = page.locator('.card input[type=checkbox]')
  await boxes.nth(0).check()
  await expect(page.getByText('1 session selected')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Merge sessions' })).toBeDisabled()
  await boxes.nth(1).check()
  await expect(page.getByText('2 sessions selected')).toBeVisible()
  await page.screenshot({ path: process.env.SHOT || 'test-results/session-merge-bar.png' })
  await page.getByRole('button', { name: 'Merge sessions' }).click()
  await expect(page.locator('.modal')).toContainText('Together: 5 books · $15.00')
  await page.screenshot({ path: process.env.SHOT2 || 'test-results/session-merge-modal.png' })
  await page.locator('.modal input[type=radio]').nth(1).check()
  await page.locator('.modal').getByRole('button', { name: 'Merge', exact: true }).click()
  await expect(page.locator('.modal')).toHaveCount(0)

  const put = calls.find(c => c.method === 'PUT' && c.url === '/sankirtan/sessions/990012')
  expect(put.body.books).toEqual([{ book_id: 1, qty: 3 }, { book_id: 4, qty: 1 }, { book_id: 3, qty: 1 }])
  expect(put.body.payments.map(p => p.amount_cents).sort()).toEqual([1000, 500].sort())
  expect(put.body.note).toBe('evening · morning')
  expect(calls.filter(c => c.method === 'DELETE').map(c => c.url)).toEqual(['/sankirtan/sessions/990011'])
  expect(calls.find(c => c.url.endsWith('/sponsored')).body).toEqual({ given: 1, sponsored: true })
})
