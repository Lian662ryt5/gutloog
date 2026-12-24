const { test, expect } = require('@playwright/test');
const { mockSupabase, passConsentAndOnboarding } = require('../fixtures/helpers');

function todayLocalDate() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

test.describe('daily wellness check-in', () => {
  test('moving a slider updates its live numeric readout', async ({ page }) => {
    await mockSupabase(page);
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);

    await page.locator('#wellnessSlider').fill('8');
    await expect(page.locator('#wellnessSliderVal')).toHaveText('8');
    await page.locator('#stressSlider').fill('2');
    await expect(page.locator('#stressSliderVal')).toHaveText('2');
  });

  test('saving writes one daily_checkins row for today, with the slider and numeric values', async ({ page }) => {
    await mockSupabase(page);
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);

    await page.locator('#wellnessSlider').fill('7');
    await page.locator('#stressSlider').fill('3');
    await page.fill('#sleepHoursInput', '6.5');
    await page.fill('#weightKgInput', '68.2');
    await page.fill('#tempCInput', '36.8');
    await page.click('#saveCheckinBtn');
    await expect(page.locator('#checkinStatus')).toContainText('Check-in saved.', { timeout: 5000 });

    const rows = await page.evaluate(() => window.__fakeTables.daily_checkins);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      user_id: 'test-user', checkin_date: todayLocalDate(),
      wellness: 7, stress: 3, sleep_hours: 6.5, weight_kg: 68.2, temp_c: 36.8,
    });
  });

  test('saving again the same day updates the existing row instead of creating a second one', async ({ page }) => {
    await mockSupabase(page);
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);

    await page.locator('#wellnessSlider').fill('4');
    await page.click('#saveCheckinBtn');
    await expect(page.locator('#checkinStatus')).toContainText('Check-in saved.', { timeout: 5000 });

    await page.locator('#wellnessSlider').fill('9');
    await page.click('#saveCheckinBtn');
    await expect(page.locator('#checkinStatus')).toContainText('Check-in saved.', { timeout: 5000 });

    const rows = await page.evaluate(() => window.__fakeTables.daily_checkins);
    expect(rows).toHaveLength(1);
    expect(rows[0].wellness).toBe(9);
  });

  test('an existing check-in for today pre-fills the form and the button reads "Update"', async ({ page }) => {
    await mockSupabase(page, {
      daily_checkins: [{
        id: 1, user_id: 'test-user', checkin_date: todayLocalDate(),
        wellness: 6, stress: 4, sleep_hours: 7, weight_kg: 70, temp_c: 36.6,
      }],
    });
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);

    await expect(page.locator('#wellnessSliderVal')).toHaveText('6', { timeout: 5000 });
    await expect(page.locator('#stressSliderVal')).toHaveText('4');
    await expect(page.locator('#sleepHoursInput')).toHaveValue('7');
    await expect(page.locator('#weightKgInput')).toHaveValue('70');
    await expect(page.locator('#saveCheckinBtn')).toHaveText('Update check-in');
  });

  test('leaving the optional numeric fields blank saves null, not zero', async ({ page }) => {
    await mockSupabase(page);
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);

    await page.click('#saveCheckinBtn');
    await expect(page.locator('#checkinStatus')).toContainText('Check-in saved.', { timeout: 5000 });

    const rows = await page.evaluate(() => window.__fakeTables.daily_checkins);
    expect(rows[0].sleep_hours).toBeNull();
    expect(rows[0].weight_kg).toBeNull();
    expect(rows[0].temp_c).toBeNull();
  });

  test('an out-of-range temperature is not saved', async ({ page }) => {
    await mockSupabase(page);
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
    await page.fill('#tempCInput', '98.6');
    await page.click('#saveCheckinBtn');
    expect(await page.evaluate(() => window.__fakeTables.daily_checkins)).toHaveLength(0);
  });
});
