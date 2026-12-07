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
