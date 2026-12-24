const { test, expect } = require('@playwright/test');
const { mockSupabase, passConsentAndOnboarding } = require('../fixtures/helpers');

// Builds a UTC-noon timestamp for a given day-of-month in the real current
// month (not a fixed/relative offset like isoAt) - the heatmap always
// defaults to viewing "today"'s month, so seed data must land there
// regardless of what day today actually is, without touching month
// boundaries the way a days-ago offset could near the start of a month.
function isoOnDayOfCurrentMonth(day, hour = 12) {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth(), day, hour, 0, 0, 0);
  return d.toISOString();
}

test.describe('monthly severity heatmap', () => {
  test('an empty month shows every cell as empty, with an honest "no entries" detail on tap', async ({ page }) => {
    await mockSupabase(page);
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
    await page.click('[data-tab="trends"]');

    const cells = page.locator('#heatmapGrid .hm-cell:not(.hm-filler)');
    await expect(cells.first()).toHaveClass(/hm-empty/, { timeout: 5000 });
    expect(await cells.evaluateAll((els) => els.every((el) => el.classList.contains('hm-empty')))).toBe(true);

    await cells.first().click();
    await expect(page.locator('#heatmapDetail')).toBeVisible();
    await expect(page.locator('#heatmapDetail')).toContainText('No entries logged');
  });

  test('a day with a severe entry (blood + high pain) is bucketed severe, and the detail strip shows its tags', async ({ page }) => {
    const entries = [
      {
        id: 1, user_id: 'test-user', ts: isoOnDayOfCurrentMonth(1), kind: 'stool',
        type: 6, tags: ['blood', 'urgent'], pain: 3, rest_id: null, rest_name: null, note: '',
      },
    ];
    await mockSupabase(page, { entries });
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
    await page.click('[data-tab="trends"]');

    // score = 3 (pain) + 1 (type 6 is abnormal) + 2 (blood) + 1 (urgent) = 7 -> severe
    const day1 = page.locator('#heatmapGrid .hm-cell:not(.hm-filler)').first();
    await expect(day1).toHaveClass(/hm-severe/, { timeout: 5000 });

    await day1.click();
    await expect(page.locator('#heatmapDetail')).toContainText('Type 6');
    await expect(page.locator('#heatmapDetail')).toContainText('Severe');
    await expect(page.locator('#heatmapDetail')).toContainText('Blood');
    await expect(page.locator('#heatmapDetail')).toContainText('Urgency');
  });

  test('a mild day (normal type, no pain, no tags) is bucketed mild, not empty', async ({ page }) => {
    const entries = [
      { id: 1, user_id: 'test-user', ts: isoOnDayOfCurrentMonth(1), kind: 'stool', type: 4, tags: [], pain: 0, rest_id: null, rest_name: null, note: '' },
    ];
    await mockSupabase(page, { entries });
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
    await page.click('[data-tab="trends"]');

    // score = 0 (pain) + 0 (type 4 is normal) = 0 -> mild (a logged day is
    // never "empty", even a calm one - empty means no data at all)
    const day1 = page.locator('#heatmapGrid .hm-cell:not(.hm-filler)').first();
    await expect(day1).toHaveClass(/hm-mild/, { timeout: 5000 });
  });

  test('the worst entry of the day decides the day\'s bucket, not an average', async ({ page }) => {
    const entries = [
      { id: 1, user_id: 'test-user', ts: isoOnDayOfCurrentMonth(1, 8), kind: 'stool', type: 4, tags: [], pain: 0, rest_id: null, rest_name: null, note: '' },
      { id: 2, user_id: 'test-user', ts: isoOnDayOfCurrentMonth(1, 20), kind: 'stool', type: 6, tags: ['blood'], pain: 3, rest_id: null, rest_name: null, note: '' },
    ];
    await mockSupabase(page, { entries });
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
    await page.click('[data-tab="trends"]');

    const day1 = page.locator('#heatmapGrid .hm-cell:not(.hm-filler)').first();
    await expect(day1).toHaveClass(/hm-severe/, { timeout: 5000 });
    await day1.click();
    await expect(page.locator('#heatmapDetail')).toContainText('2 entries');
  });

  test('prev/next month navigation re-queries and the Today button returns to the current month', async ({ page }) => {
    await mockSupabase(page);
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
    await page.click('[data-tab="trends"]');

    const currentLabel = await page.locator('#heatmapMonthLabel').textContent();
    await page.click('#heatmapPrevBtn');
    await expect(page.locator('#heatmapMonthLabel')).not.toHaveText(currentLabel, { timeout: 5000 });

    await page.click('#heatmapTodayBtn');
    await expect(page.locator('#heatmapMonthLabel')).toHaveText(currentLabel, { timeout: 5000 });
  });

  test('the grid is Monday-first: the first cell is never a visual gap unless the month genuinely starts after Monday', async ({ page }) => {
    await mockSupabase(page);
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
    await page.click('[data-tab="trends"]');

    const fillerCount = await page.evaluate(() => {
      const now = new Date();
      const firstWeekday = new Date(now.getFullYear(), now.getMonth(), 1).getDay(); // 0=Sun..6=Sat
      return (firstWeekday + 6) % 7; // expected Monday-first leading-blank count
    });
    await expect(page.locator('#heatmapGrid .hm-filler')).toHaveCount(fillerCount);
  });

  test('all four legend swatches render at the same small size', async ({ page }) => {
    await mockSupabase(page);
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
    await page.click('[data-tab="trends"]');
    const boxes = await page.locator('.hl-swatch').evaluateAll((els) => els.map((el) => {
      const r = el.getBoundingClientRect();
      return { w: r.width, h: r.height, before: getComputedStyle(el, '::before').content };
    }));
    expect(boxes).toHaveLength(4);
    boxes.forEach((b) => expect(b).toEqual(boxes[1]));
    expect(boxes[0].w).toBeLessThan(20);
  });
});
