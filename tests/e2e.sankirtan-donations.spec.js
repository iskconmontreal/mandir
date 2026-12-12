import { expect, request } from '@playwright/test'
import { test, loginAsReal, API } from './e2e.fixtures.js'

// Requires goloka's /api/sankirtan/donations routes (the website's "Sponsor books").

const ref = (p) => p + '-' + Array.from({ length: 5 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 31)]).join('')

// The website's own call: one row per reference.
async function seed(token, r, body) {
  const ctx = await request.newContext()
  const res = await ctx.put(`${API}/api/sankirtan/donations/${r}`, { data: body, headers: { Authorization: 'Bearer ' + token } })
  expect(res.ok(), await res.text()).toBeTruthy()
  await ctx.dispose()
}

test.describe('e2e: sankirtan donations', () => {
  test('verify an Interac donation, then send it to the temple', async ({ page }) => {
    const token = await loginAsReal(page, 'admin')
    const interac = ref('SI'), card = ref('SP'), name = `E2E Donor ${Date.now()}`
    await seed(token, interac, {
      method: 'interac', amount_cents: 5000, occurred_at: '2026-11-20', what: 'Sponsor books', tax_receipt_requested: true,
      donor: { name, email: 'donor@example.com', phone: '514 555 0100', address: { line1: '1 Test St', city: 'Montréal', province: 'QC', postal_code: 'H1V 2C5' } },
    })
    await seed(token, card, { method: 'card', amount_cents: 10800, occurred_at: '2026-11-20', what: 'Sponsor a box of Bhagavad-gītās' })

    await page.goto('/app/sankirtan/?tab=donations')
    const mine = page.locator('.donation-card', { hasText: name })
    await expect(mine).toBeVisible({ timeout: 15_000 })
    await expect(mine).toContainText('To verify')
    // the card sponsor asked for no receipt: anonymous, already verified by Stripe
    const anon = page.locator('.donation-card', { hasText: card })
    await expect(anon).toContainText('Anonymous')
    await expect(anon).toContainText('Money received')

    // a test row is deleted for good
    await anon.click()
    await anon.getByRole('button', { name: 'Delete' }).click()
    await anon.getByRole('button', { name: 'Yes, delete' }).click()
    await expect(anon).toHaveCount(0, { timeout: 15_000 })

    // step 1: the bank says 55 $, not 50 $
    await page.locator('.seg', { hasText: 'To verify' }).click()
    await mine.click()
    await expect(mine.locator(`#don-amt-${interac}`)).toHaveValue('50.00')
    await mine.locator(`#don-amt-${interac}`).fill('55')
    await mine.getByRole('button', { name: 'Money received' }).click()
    await expect(mine).toHaveCount(0, { timeout: 15_000 })

    // step 2: attach the proof, then send to the temple office
    await page.locator('.seg', { hasText: 'To send to the temple' }).click()
    await expect(mine).toContainText('$55.00')
    await mine.click()
    await page.setInputFiles(`#don-proof-${interac}`, { name: 'bank deposit.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n') })
    await expect(mine).toContainText('Proof ✓', { timeout: 15_000 })
    await expect(mine).toContainText('bank deposit.pdf')
    await mine.locator('input[type=checkbox]').check()
    await page.getByRole('button', { name: /Send to the temple \(1\)/ }).click()
    await page.getByRole('button', { name: 'Yes, send' }).click()
    await expect(mine).toHaveCount(0, { timeout: 15_000 })

    await page.locator('.seg', { hasText: 'Sent' }).click()
    await expect(mine).toContainText('Sent to temple')
    // what went to the temple can no longer be deleted
    await mine.click()
    await expect(mine.getByRole('button', { name: 'Delete' })).toHaveCount(0)
  })

  test('record a sponsorship received in person, and catch the same money twice', async ({ page }) => {
    await loginAsReal(page, 'admin')
    // an amount no other run used, so the double-entry check only sees this test's rows
    const dollars = (150 + Math.floor(Math.random() * 9000) / 100).toFixed(2)
    const what = `E2E box ${Date.now()}`
    await page.goto('/app/sankirtan/?tab=donations')
    const record = async () => {
      await page.getByRole('button', { name: '+ Record sponsorship' }).click()
      const form = page.getByTestId('sponsorship-modal')
      await form.locator('#spf-amount').fill(dollars)
      await expect(form.locator('#spf-books')).toHaveValue('24')
      await form.locator('#spf-what').fill(what)
      await form.getByRole('button', { name: 'Record' }).click()
      return form
    }
    await record()
    const rows = page.locator('.donation-card', { hasText: what })
    await expect(rows).toHaveCount(1, { timeout: 15_000 })
    await expect(rows.first()).toContainText('In person · Cash')
    await expect(rows.first()).toContainText('24 books')
    await expect(rows.first()).toContainText('$' + dollars)

    // the same amount the same day: asked first, recorded only when it is another one
    const form = await record()
    await expect(form).toContainText('Already recorded?')
    await form.getByRole('button', { name: "No, it's another sponsorship" }).click()
    await expect(rows).toHaveCount(2, { timeout: 15_000 })

    // the sponsored-books counter on the Sessions tab counts them
    await page.goto('/app/sankirtan/?tab=sessions')
    await page.locator('details', { hasText: 'History' }).locator('summary').click()
    await expect(page.locator('details', { hasText: 'History' })).toContainText(what)
  })
})
