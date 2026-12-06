import { expect } from '@playwright/test'
import { test, loginAsReal } from './e2e.fixtures.js'

test('catalog filters survive leaving the tab and coming back', async ({ page }) => {
  await loginAsReal(page, 'admin')
  await page.goto('/app/sankirtan/?tab=catalog')
  const bar = page.locator('sankirtan-catalog-tab .filter-bar')
  const lang = bar.locator('select').nth(2), cover = bar.locator('select').nth(3)
  await expect(lang.locator('option')).toHaveCount(14)
  for (let i = 0; i < 3; i++) {
    await lang.selectOption('French')
    await cover.selectOption('Hard')
    await page.locator('.pill-tab', { hasText: 'Sessions' }).click()
    await page.locator('.pill-tab', { hasText: 'Catalog' }).click()
    await expect(lang.locator('option')).toHaveCount(14)
    await expect(lang).toHaveValue('French')
    await expect(cover).toHaveValue('Hard')
    await bar.getByRole('button', { name: 'Clear' }).click()
    await expect(lang).toHaveValue('')
    await expect(cover).toHaveValue('')
    await expect(bar.getByRole('button', { name: 'Clear' })).toBeHidden()
  }
  await lang.selectOption('Spanish')
  await expect(bar.getByRole('button', { name: 'Clear' })).toBeVisible()
  await expect(lang.locator('option')).toHaveCount(14)
})
