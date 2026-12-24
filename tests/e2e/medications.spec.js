const { test, expect } = require('@playwright/test');
const { mockSupabase, passConsentAndOnboarding } = require('../fixtures/helpers');

test.describe('medication tracker', () => {
  test('adding a medication shows it in the list with a default schedule and "not taken yet"', async ({ page }) => {
    await mockSupabase(page);
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
    await page.click('[data-tab="log"]');

    await page.fill('#medNameInput', 'Mesalazine');
    await page.fill('#medDoseInput', '800mg');
    await page.selectOption('#medTimesPerDaySelect', '2');
    await page.click('#addMedicationBtn');

    const row = page.locator('.med-row').first();
    await expect(row).toContainText('Mesalazine', { timeout: 5000 });
    await expect(row).toContainText('800mg');
    await expect(row).toContainText('2x/day');
    await expect(row).toContainText('not taken yet');
    await expect(row.locator('.med-schedule-time')).toHaveCount(2);

    const rows = await page.evaluate(() => window.__fakeTables.medications);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Mesalazine', dose: '800mg', times_per_day: 2, active: true });
  });

  test('tapping Take logs a dose and the "last taken" line updates immediately', async ({ page }) => {
    await mockSupabase(page, {
      medications: [{ id: 1, user_id: 'test-user', name: 'Mesalazine', dose: '800mg', times_per_day: 1, active: true, schedule: ['09:00'], created_at: new Date().toISOString() }],
    });
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
    await page.click('[data-tab="log"]');

    const row = page.locator('.med-row').first();
    await expect(row).toContainText('not taken yet', { timeout: 5000 });
    await row.locator('.med-take-btn').click();
    await expect(row).toContainText('last taken just now', { timeout: 5000 });

    const doses = await page.evaluate(() => window.__fakeTables.medication_doses);
    expect(doses).toHaveLength(1);
    expect(doses[0]).toMatchObject({ medication_id: 1, skipped: false });
  });

  test('removing a medication hides it from the list without deleting its row (soft-remove via active)', async ({ page }) => {
    await mockSupabase(page, {
      medications: [{ id: 1, user_id: 'test-user', name: 'Mesalazine', dose: null, times_per_day: 1, active: true, schedule: ['09:00'], created_at: new Date().toISOString() }],
    });
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
    await page.click('[data-tab="log"]');
    await expect(page.locator('.med-row')).toHaveCount(1, { timeout: 5000 });

    page.once('dialog', (d) => d.accept());
    await page.locator('[data-medremove]').click();
    await expect(page.locator('.med-row')).toHaveCount(0, { timeout: 5000 });
    await expect(page.locator('#medicationTrackerList')).toContainText('No medications added yet.');

    const rows = await page.evaluate(() => window.__fakeTables.medications);
    expect(rows).toHaveLength(1); // still there
    expect(rows[0].active).toBe(false); // just hidden
  });

  test('editing a reminder time saves to that medication\'s schedule', async ({ page }) => {
    await mockSupabase(page, {
      medications: [{ id: 1, user_id: 'test-user', name: 'Mesalazine', dose: null, times_per_day: 1, active: true, schedule: ['09:00'], created_at: new Date().toISOString() }],
    });
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
    await page.click('[data-tab="log"]');

    const timeInput = page.locator('.med-schedule-time').first();
    await expect(timeInput).toHaveValue('09:00', { timeout: 5000 });
    await timeInput.fill('21:30');
    await timeInput.dispatchEvent('change');

    await expect(async () => {
      const rows = await page.evaluate(() => window.__fakeTables.medications);
      expect(rows[0].schedule).toEqual(['21:30']);
    }).toPass({ timeout: 5000 });
  });

  test('a failed load says so rather than claiming there are no medications', async ({ page }) => {
    await mockSupabase(page);
    await page.addInitScript(() => { window.__failTables = ['medications']; });
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
    await page.click('[data-tab="log"]');
    await expect(page.locator('#medicationTrackerList')).toContainText('Could not load your medications');
  });
});
