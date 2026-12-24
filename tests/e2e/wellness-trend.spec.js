const { test, expect } = require('@playwright/test');
const { mockSupabase, passConsentAndOnboarding } = require('../fixtures/helpers');

function checkin(daysAgo, wellness, stress, sleep = null) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { id: daysAgo + 1, user_id: 'test-user', checkin_date: date, wellness, stress, sleep_hours: sleep, weight_kg: null, temp_c: null };
}
async function openTrends(page, daily_checkins) {
  await mockSupabase(page, { daily_checkins });
  await page.goto('/index.html');
  await passConsentAndOnboarding(page);
  await page.click('[data-tab="trends"]');
}

test.describe('wellness chart', () => {
  test('draws solid wellness and dashed stress lines with a summary', async ({ page }) => {
    await openTrends(page, [checkin(2, 4, 8, 6), checkin(1, 6, 6), checkin(0, 8, 4, 8)]);
    const lines = page.locator('#wellnessChart polyline');
    await expect(lines).toHaveCount(2);
    await expect(lines.nth(0)).not.toHaveAttribute('stroke-dasharray');
    await expect(lines.nth(1)).toHaveAttribute('stroke-dasharray', '4 3');
    // The unlogged sleep day is left out of the average, not counted as zero.
    await expect(page.locator('#wellnessSummaryRow .ws-n')).toHaveText(['6.0', '6.0', '7.0h', '3']);
  });

  test('follows the existing 14/30/90-day buttons', async ({ page }) => {
    await openTrends(page, [checkin(60, 2, 2), checkin(20, 4, 4), checkin(1, 9, 9)]);
    const count = page.locator('#wellnessSummaryRow .ws-n').last();
    await expect(count).toHaveText('1');
    await page.click('.trend-tabs [data-range="30"]');
    await expect(count).toHaveText('2');
    await page.click('.trend-tabs [data-range="90"]');
    await expect(count).toHaveText('3');
    await expect(page.locator('#trendChart .trend-bar-col')).toHaveCount(90);
  });

  test('a gap in logging splits the line instead of bridging it', async ({ page }) => {
    await openTrends(page, [checkin(6, 5, 5), checkin(5, 6, 5), checkin(1, 7, 5), checkin(0, 8, 5)]);
    await expect(page.locator('#wellnessChart polyline')).toHaveCount(4);
  });

  test('a single check-in is still drawn, as a dot', async ({ page }) => {
    await openTrends(page, [checkin(0, 7, 3)]);
    await expect(page.locator('#wellnessChart polyline[stroke-linecap="round"]')).toHaveCount(2);
  });

  test('no data and a failed load say different things', async ({ page }) => {
    await openTrends(page, []);
    await expect(page.locator('#wellnessChart')).toContainText('Log a daily check-in');
    await page.evaluate(() => { window.__failTables = ['daily_checkins']; });
    await page.click('.trend-tabs [data-range="30"]');
    await expect(page.locator('#wellnessChart')).toContainText('Could not load');
  });
});
