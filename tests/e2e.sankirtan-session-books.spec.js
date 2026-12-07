import { expect } from '@playwright/test'
import { test, loginAsReal } from './e2e.fixtures.js'

const BOOKS = [
  { id: 1, title: 'Bhagavad-gita', category: 'hard', language: 'English', points_per_unit: 2, active: true },
  { id: 2, title: 'Bhagavad-gita', category: 'soft', language: 'French', points_per_unit: 2, active: true },
  { id: 3, title: 'Beyond Birth and Death', category: 'soft', language: 'French', points_per_unit: 0.25, active: true },
  { id: 4, title: 'A Second Chance', category: 'soft', language: 'English', points_per_unit: 0.25, active: true },
]

test('edit session: language and title narrow the book list', async ({ page }) => {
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
  await page.getByRole('button', { name: 'Add book' }).click()

  const picked = page.locator('.modal select').nth(2)
  const fresh = page.locator('.modal select').nth(3)
  await expect(fresh.locator('option')).toHaveCount(5)

  await page.selectOption('#se-book-lang', 'French')
  await expect(fresh.locator('option')).toHaveCount(3)
  // The book already on the session stays listed and selected.
  await expect(picked).toHaveValue('1')

  await page.getByPlaceholder('Find a title…').fill('gita')
  await expect(fresh.locator('option')).toHaveCount(2)
  await fresh.selectOption('2')
  await expect(fresh).toHaveValue('2')
  await page.screenshot({ path: process.env.SHOT || 'test-results/session-books.png' })
})
