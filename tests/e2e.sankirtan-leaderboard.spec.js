import { expect } from '@playwright/test'
import { test, loginAsReal } from './e2e.fixtures.js'

const day = new Date().toISOString().slice(0, 8) + '01T00:00:00Z'
const line = (book_id, title, qty, lang = 'English', cat = 'S1') => ({ book_id, title_snapshot: title, language_snapshot: lang, category_snapshot: cat, qty })

test('books distributed: total card plus each row\'s own titles', async ({ page }) => {
  await loginAsReal(page, 'admin')
  await page.route('**/api/sankirtan/leaderboard?*', route => route.fulfill({ json: { results: [
    { distributor_name: 'Bhakti Academy', points: 9, books: 9, collected_cents: 268111, cost_cents: 134055, is_group: true,
      members: [{ distributor_name: 'Joy', points: 5, books: 5 }, { distributor_name: 'Amala', points: 4, books: 4 }] },
    { distributor_name: 'Luv Das', points: 3, books: 3, collected_cents: 0 },
    { distributor_name: 'Remy&Fern', points: 2, books: 2, collected_cents: 50000, is_group: true,
      members: [{ distributor_name: 'Remy', points: 1, books: 1 }, { distributor_name: 'Fern', points: 1, books: 1 }] },
  ] } }))
  await page.route('**/api/sankirtan/sessions-export.json', route => route.fulfill({ json: { sessions: [
    { distributor_name: 'Joy', occurred_at: day, books: [line(1, 'Bhagavad-gita', 5)] },
    { distributor_name: 'Amala', occurred_at: day, books: [line(2, 'La Science de la Réalisation', 4, 'French', 'H2')] },
    { distributor_name: 'Luv Das', occurred_at: day, books: [line(1, 'Bhagavad-gita', 3)] },
  ] } }))
  const ago = n => new Date(Date.now() - n * 864e5).toISOString()
  await page.route('**/api/sankirtan/sessions?*', route => route.fulfill({ json: { items: [
    { id: 1, distributor_name: 'Joy', occurred_at: ago(40), total_books: 5, collected_cents: 1000 },
    { id: 2, distributor_name: 'Amala', occurred_at: ago(20), total_books: 0, collected_cents: 500 },
  ] } }))
  await page.goto('/app/sankirtan/?tab=leaderboard')

  const card = page.locator('.card').filter({ has: page.locator('h3', { hasText: 'Books distributed' }) })
  await expect(card).toContainText('12 books · 2 titles')
  await expect(card.locator('tr', { hasText: 'Bhagavad-gita' })).toContainText('8')

  // Devotees view: a row opens to its own titles.
  const table = page.locator('.card').filter({ has: page.locator('th', { hasText: 'Distributor' }) })
  await table.locator('tr', { hasText: 'Luv Das' }).first().click()
  await expect(table).toContainText('×3')

  // Groups view: the group row lists its devotees and their combined titles.
  await page.getByRole('tab', { name: 'Groups' }).click()
  await table.locator('tr', { hasText: 'Bhakti Academy' }).first().click()
  await expect(table).toContainText('2 devotees')
  await expect(table).toContainText('La Science de la Réalisation')
  await expect(table).toContainText('×5')
  await expect(table).toContainText('×4')

  // The total card is unaffected.
  await expect(card).toContainText('12 books · 2 titles')

  // Teams live in the Metrics tab; the header keeps its three totals.
  await expect(page.locator('.sk-stat')).toHaveCount(3)
  await expect(page.locator('.sk-stat').first()).toContainText('all time')
  await page.getByRole('tab', { name: 'Metrics' }).click()
  const teams = page.locator('.card').filter({ has: page.locator('h3', { hasText: 'Teams' }) })
  // Most distributed books, top first, with a period switch.
  const top = page.locator('.card').filter({ has: page.locator('h3', { hasText: 'Most distributed books' }) })
  await expect(top).toContainText('12 books · 2 titles')
  await expect(top.locator('.lang-row').first()).toContainText('Bhagavad-gita')
  await expect(top.locator('.lang-row').first()).toContainText('8')
  // Languages of the period: share of each, biggest first.
  await expect(top.locator('.pie-row')).toHaveText([/English\s*8\s*66.7%/, /French\s*4\s*33.3%/])
  await expect(top.locator('.pie-hole')).toContainText('12')
  await top.getByRole('tab', { name: 'This Month' }).click()
  await expect(top).toContainText('12 books · 2 titles')
  await top.getByRole('tab', { name: 'Last 90 days' }).click()
  await top.getByLabel('Language', { exact: true }).selectOption('French')
  await expect(top.locator('.lang-row')).toHaveCount(1)
  await expect(top).toContainText('4 books · 1 title')
  await top.getByLabel('Cover type').selectOption('Soft cover')
  await expect(top).toContainText('No books match these filters.')
  await top.getByLabel('Language', { exact: true }).selectOption('')
  await expect(top.locator('.lang-row').first()).toContainText('Bhagavad-gita')
  await top.getByLabel('Cover type').selectOption('')
  await expect(top.locator('.lang-row')).toHaveCount(2)

  await expect(teams.locator('tr', { hasText: 'Bhakti Academy' })).toContainText('$2,681.11')
  await expect(teams.locator('tr', { hasText: 'Bhakti Academy' })).toContainText('50%')
  await expect(teams.locator('tr', { hasText: 'Remy&Fern' })).toContainText('$500.00')
  // A group shows when it last went out and last gave a book; long without books is flagged.
  await expect(teams.locator('tr', { hasText: 'Bhakti Academy' }).locator('.quiet')).toHaveText(/Last session (19|20|21) days ago · last books (39|40|41) days ago/)
  await expect(teams.locator('tbody tr')).toHaveCount(3)   // lone distributors are listed too
  await expect(teams.locator('tfoot')).toContainText('14')
  await expect(teams.locator('tfoot')).toContainText('$3,181.11')

  // Teams open on All time; this year is always offered.
  const year = new Date().getFullYear()
  await expect(teams.getByLabel('Period')).toHaveValue('all')
  await expect(teams.locator('tfoot')).toContainText('this month')
  await teams.getByLabel('Period').selectOption(String(year))
  await expect(teams.locator('tfoot .dim').first()).toBeVisible()

  // A single month can be picked too; the "this month" lines go away.
  const mm = String(new Date().getMonth() + 1).padStart(2, '0')
  await teams.getByLabel('Period').selectOption(`${year}-${mm}`)
  await expect(teams.locator('tfoot .dim').first()).toBeHidden()
  await expect(teams.locator('tr', { hasText: 'Bhakti Academy' }).locator('.quiet')).toBeHidden()   // "last session" is about now, not a past month

  // Months start at the first session ever (40 days ago here), not in January.
  const firstDay = new Date(Date.now() - 40 * 864e5)
  const monthCount = firstDay.getUTCFullYear() < year ? new Date().getMonth() + 1 : new Date().getMonth() - firstDay.getUTCMonth() + 1
  // Month by month: each group has its own column, lone distributors share one, plus the total.
  const months = page.locator('.card').filter({ has: page.locator('h3', { hasText: 'Month by month' }) })
  await expect(months.locator('thead th')).toHaveText(['Month', 'Bhakti Academy', 'Remy&Fern', 'Individuals', 'Total'])
  await expect(months.locator('tbody tr')).toHaveCount(monthCount)
  const first = months.locator('tbody tr').first()
  await expect(first.locator('td').nth(1)).toContainText('9 books')
  await expect(first.locator('td').nth(1)).toContainText('$2,681.11 · BBT 50%')
  await expect(first.locator('td').nth(2)).toContainText('2 books')
  await expect(first.locator('td').nth(4)).toContainText('14 books')
  await expect(first.locator('td').nth(4)).toContainText('$3,181.11')

  // The chart draws the same months, January first, and switches measure.
  const chart = months.locator('.month-chart')
  await expect(chart.locator('.mc-key')).toHaveText(['Bhakti Academy', 'Remy&Fern', 'Individuals'])
  await expect(chart.locator('.mc-col')).toHaveCount(monthCount)
  // Hovering a month shows every group's numbers and the total.
  await chart.locator('.mc-col').first().hover()
  const tip = chart.locator('.mc-col').first().locator('.mc-tip')
  await expect(tip).toBeVisible()
  await expect(tip.locator('.mc-tip-row').first()).toHaveText(/Bhakti Academy\s*9 books · \$2,681\.11 · BBT 50%/)
  await expect(tip.locator('.mc-tip-row').nth(2)).toHaveText(/Individuals\s*3 books/)
  await expect(tip.locator('.mc-tip-total')).toHaveText(/Total\s*14 books · \$3,181\.11 · BBT 42%/)
  await expect(chart.locator('.mc-ticks span').first()).toHaveText('20')
  await chart.getByRole('tab', { name: 'BBT %' }).click()
  await chart.getByRole('tab', { name: 'Collected' }).click()
  await expect(chart.getByRole('tab', { name: 'Collected' })).toHaveClass(/pill-tab-active/)
})
