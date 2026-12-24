const { test, expect } = require('@playwright/test');
const { mockSupabase, passConsentAndOnboarding, isoAt } = require('../fixtures/helpers');

test.describe('premium / checkout', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page);
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
  });

  test('all three plans render with their prices, Annual marked best value', async ({ page }) => {
    const grid = page.locator('#pricingGrid');
    await expect(grid).toContainText('Monthly');
    await expect(grid).toContainText('£3.99');
    await expect(grid).toContainText('Annual');
    await expect(grid).toContainText('£24.99');
    await expect(grid).toContainText('7-day free trial');
    await expect(grid).toContainText('Lifetime');
    await expect(grid).toContainText('£39.99');
  });

  test('the free badge shows when no plan is owned', async ({ page }) => {
    await expect(page.locator('#planBadge')).toHaveText('Free');
  });

  test('choosing a plan redirects to its Stripe Payment Link with the signed-in user id attached', async ({ page }) => {
    // startCheckout() does a real window.location navigation - intercept
    // Stripe's domain rather than letting the test actually try to reach it.
    let capturedUrl = null;
    await page.route('https://buy.stripe.com/**', async (route) => {
      capturedUrl = route.request().url();
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<html>stripe</html>' });
    });

    await page.click('.plan-card:has-text("Monthly") button');
    await page.waitForURL('https://buy.stripe.com/**', { timeout: 5000 });

    expect(capturedUrl).toContain('buy.stripe.com');
    const parsed = new URL(capturedUrl);
    expect(parsed.searchParams.get('client_reference_id')).toBe('test-user');
  });
});

test.describe('plans already owned', () => {
  test('a Lifetime member is not offered plans they would be paying for twice', async ({ page }) => {
    await mockSupabase(page, { profiles: [{ id: 'test-user', tier: 'lifetime' }] });
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
    await expect(page.locator('#planBadge')).toHaveText('Lifetime');
    for (const plan of ['monthly', 'annual']) {
      await expect(page.locator(`#pricingGrid [data-plan="${plan}"]`)).toBeDisabled();
      await expect(page.locator(`#pricingGrid [data-plan="${plan}"]`)).toHaveText('Included');
    }
  });
});

test.describe('premium insights', () => {
  const localDay = (daysAgo) => { const d = new Date(); d.setDate(d.getDate() - daysAgo); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

  // Curry on days 3, 9, 15… is always followed by a flagged entry an hour
  // later; Rice on days 6, 12, 18… never has one inside its 48 hours.
  function seed(tier) {
    const entries = [], daily_checkins = [], medication_doses = [];
    let id = 1;
    for (let day = 1; day <= 59; day++) {
      const bad = day % 6 === 3;
      entries.push({ id: id++, user_id: 'test-user', ts: isoAt(day, 14), kind: 'stool', type: 4, tags: bad ? ['blood'] : [], pain: bad ? 3 : 0 });
      if (day % 3 === 0) entries.push({ id: id++, user_id: 'test-user', ts: isoAt(day, bad ? 13 : 20), kind: 'food', food_name: bad ? 'Curry' : 'Rice' });
      daily_checkins.push({ user_id: 'test-user', checkin_date: localDay(day), wellness: day < 30 ? 8 : 4, stress: bad ? 9 : 2, sleep_hours: bad ? 4 : 8 });
    }
    // Two tablets a day for 10 full days: both on days 1-5, and three on day 6.
    for (let day = 1; day <= 5; day++) for (const h of [8, 20]) medication_doses.push({ id: id++, user_id: 'test-user', medication_id: 1, taken_at: isoAt(day, h), skipped: false });
    for (const h of [8, 12, 20]) medication_doses.push({ id: id++, user_id: 'test-user', medication_id: 1, taken_at: isoAt(6, h), skipped: false });
    return {
      entries, daily_checkins, medication_doses,
      medications: [{ id: 1, user_id: 'test-user', name: 'Mesalazine', times_per_day: 2, active: true, schedule: [], created_at: isoAt(11) }],
      profiles: [{ id: 'test-user', tier }],
    };
  }
  async function openTrends(page, tables) {
    await mockSupabase(page, tables);
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
    await page.click('#tab-trends');
  }

  test('members get all five sections, worked out correctly', async ({ page }) => {
    await openTrends(page, seed('annual'));
    const card = page.locator('#premiumInsights');
    const section = (title) => card.locator('.pi-section', { hasText: title });
    await expect(section('Last 30 days')).toContainText('4.0/10 → 8.0/10');
    await expect(section('Last 30 days')).toContainText('Better');
    await expect(section('Food patterns').locator('.pi-row', { hasText: 'Curry' })).toContainText('10 of 10More than usual');
    await expect(section('Food patterns').locator('.pi-row', { hasText: 'Rice' })).toContainText('0 of 9Less than usual');
    await expect(section('Sleep and stress').locator('.pi-row', { hasText: 'Sleep' })).toContainText('4.0h8.0h');
    await expect(section('Time of day').locator('.pi-row', { hasText: 'Afternoon' })).toContainText('59 · 10 flagged');
    // 12 of 20: the third tablet on day 6 doesn't make up for a missed day.
    await expect(section('Medication doses')).toContainText('12 of 20 · 60%');
  });

  test('a member with nothing logged is told what each section needs', async ({ page }) => {
    await openTrends(page, { profiles: [{ id: 'test-user', tier: 'monthly' }] });
    await expect(page.locator('#premiumInsights .pi-section')).toHaveCount(5);
    await expect(page.locator('#premiumInsights')).not.toContainText(/NaN|undefined|null|Infinity/);
  });

  test('free users see what it includes and can get to the plans; the free cards stay free', async ({ page }) => {
    await openTrends(page, seed('free'));
    await expect(page.locator('#premiumInsights .pi-section')).toHaveCount(0);
    await expect(page.locator('#foodCorrelation')).toContainText('Curry');
    await expect(page.locator('#generateReportBtn')).toBeEnabled();
    await page.click('#seePremiumBtn');
    await expect(page.locator('#pricingCard')).toBeInViewport();
  });

  test('a member whose plan cannot be checked is not shown the sales pitch', async ({ page }) => {
    await page.addInitScript(() => { window.__failTables = ['profiles']; });
    await openTrends(page, seed('annual'));
    await expect(page.locator('#premiumInsights')).toContainText('Could not check your plan');
    await expect(page.locator('#seePremiumBtn')).toHaveCount(0);
    await page.evaluate(() => { window.__failTables = []; });
    await page.click('#retryPremiumBtn');
    await expect(page.locator('#premiumInsights .pi-section')).toHaveCount(5);
  });
});
