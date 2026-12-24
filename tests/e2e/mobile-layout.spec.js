const { test, expect } = require('@playwright/test');
const { mockSupabase, passConsentAndOnboarding } = require('../fixtures/helpers');

// A narrow, small-Android-class viewport (the default Playwright chromium
// project runs desktop-sized unless overridden per-test) - this is where a
// flex row without a shrink safety net actually shows horizontal overflow,
// not on a desktop-width run of the same suite.
const NARROW_VIEWPORT = { width: 360, height: 740 };

async function horizontalOverflowPx(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

// Every tab, including the admin-only one, so a newly added tab that isn't
// listed here fails the "covers every tab" assertion below.
const ALL_TABS = ['home', 'log', 'restrooms', 'trends', 'themes', 'achievements', 'profile', 'admin'];
const PHONE_WIDTHS = [320, 375];

// Late December, so every chart label is at its widest ("12/24") whatever
// day the suite really runs on.
const FIXED_NOW = new Date(2026, 11, 28, 12);

// A flagged entry on each of the 14 days up to FIXED_NOW: flagged columns
// carry a "▲" glyph, which is wider than a bar in the denser chart ranges.
function flaggedEntries() {
  return Array.from({ length: 14 }, (_, i) => ({
    id: i + 1, user_id: 'test-user', ts: new Date(2026, 11, 28 - i, 9).toISOString(), kind: 'stool',
    type: 4, tags: ['urgent'], pain: 2, rest_id: null, rest_name: null, note: '',
  }));
}

async function openAppAsAdmin(page, width, seedTables = {}) {
  await page.setViewportSize({ width, height: 740 });
  await mockSupabase(page, {
    profiles: [{ id: 'test-user', username: 'sam', tier: 'free', theme: 'default', is_admin: true }],
    ...seedTables,
  });
  await page.goto('/index.html');
  await passConsentAndOnboarding(page);
  await expect(page.locator('#tab-admin')).toBeVisible();
}

test.describe('no tab overflows horizontally at phone widths', () => {
  for (const width of PHONE_WIDTHS) {
    for (const tab of ALL_TABS) {
      test(`the ${tab} tab fits a ${width}px-wide viewport`, async ({ page }) => {
        await openAppAsAdmin(page, width);
        const tabNames = await page.locator('.tabbtn').evaluateAll(btns => btns.map(b => b.dataset.tab));
        expect(tabNames, 'ALL_TABS covers every tab').toEqual(ALL_TABS);

        await page.click(`[data-tab="${tab}"]`);
        await expect(page.locator(`#page-${tab}`)).toBeVisible();
        // Async-rendered content that has overflowed before - wait for it so
        // the measurement can't pass just by running too early.
        if (tab === 'home') await expect(page.locator('#secureEmailBtn')).toBeVisible();
        if (tab === 'trends') await expect(page.locator('.trend-labels span')).toHaveCount(14);
        expect(await horizontalOverflowPx(page)).toBeLessThanOrEqual(1);
      });
    }

    for (const range of [14, 30, 90]) {
      test(`the ${range}-day trends chart with flagged days fits a ${width}px-wide viewport`, async ({ page }) => {
        await page.clock.setFixedTime(FIXED_NOW); // fakes Date only, timers still run
        await openAppAsAdmin(page, width, { entries: flaggedEntries() });
        await page.click('[data-tab="trends"]');
        await page.click(`.trend-tabs button[data-range="${range}"]`);
        await expect(page.locator('.trend-bar-col')).toHaveCount(range);
        await expect(page.locator('.trend-bar.flag')).toHaveCount(14);
        expect(await horizontalOverflowPx(page)).toBeLessThanOrEqual(1);

        // Fitting must not come from squashing dates into each other.
        const labels = await page.locator('.trend-labels span').evaluateAll(spans => spans
          .filter(s => s.textContent && getComputedStyle(s).visibility !== 'hidden')
          .map(s => {
            const r = document.createRange();
            r.selectNodeContents(s);
            const { left, right } = r.getBoundingClientRect();
            return { left, right };
          }));
        expect(labels.length).toBeGreaterThan(1);
        for (let i = 1; i < labels.length; i++) {
          expect(labels[i].left).toBeGreaterThanOrEqual(labels[i - 1].right);
        }
      });
    }
  }
});

test.describe('mobile layout', () => {
  test('the bottom tab bar does not overflow the viewport on a common small-Android width', async ({ page }) => {
    // Regression: .tabbtn was flex:1 with no min-width override, so a flex
    // item's default min-width:auto (its label's own min-content width)
    // refused to shrink below "Restrooms"/"Achievements"-length labels -
    // with 7 visible tabs on a 360px-wide device, that pushed the whole
    // tab bar (and the page) wider than the viewport on every load,
    // independent of anything the user typed.
    await page.setViewportSize(NARROW_VIEWPORT);
    await mockSupabase(page);
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
    expect(await horizontalOverflowPx(page)).toBeLessThanOrEqual(1); // 1px tolerance for subpixel rounding
  });

  for (const width of [320, 360, 430, 740]) {
    test(`every tab label shows in full, without overlapping, at ${width}px`, async ({ page }) => {
    await openAppAsAdmin(page, width); // 8 tabs, the most there can be
    const cut = await page.locator('.tabbtn').evaluateAll((btns) => btns.filter((b) => b.scrollWidth > b.clientWidth).map((b) => b.dataset.tab));
    expect(cut).toEqual([]);

    // Positive check on real layout: adjacent tab buttons' own boxes never
    // overlap either (independent of the text-clipping check above).
    const rects = await page.evaluate(() =>
      [...document.querySelectorAll('.tabbtn')].filter(b => !b.hidden).map(b => b.getBoundingClientRect().toJSON())
    );
    for (let i = 1; i < rects.length; i++) {
      expect(rects[i].left).toBeGreaterThanOrEqual(rects[i - 1].right - 1); // 1px rounding tolerance
    }
    });
  }

  test('on a phone the tab bar stays on screen, and each tab opens at its top', async ({ page }) => {
    await openAppAsAdmin(page, 375);
    await page.evaluate(() => window.scrollTo(0, 900));
    await expect(page.locator('#tab-trends')).toBeInViewport({ ratio: 1 });
    await page.click('#tab-trends');
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    // The last thing on the page must be able to scroll clear of the bar.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const { foot, bar } = await page.evaluate(() => ({
      foot: document.querySelector('.legal-footer').getBoundingClientRect().bottom,
      bar: document.querySelector('.tabbar').getBoundingClientRect().top,
    }));
    expect(foot).toBeLessThanOrEqual(bar);
  });

  test('no text field is small enough to make iOS zoom the page on focus', async ({ page }) => {
    await openAppAsAdmin(page, 375, {
      medications: [{ id: 1, user_id: 'test-user', name: 'Mesalazine', dose: '', times_per_day: 1, active: true, schedule: ['09:00'], created_at: '2026-01-01T00:00:00Z' }],
      restrooms: [{ id: 1, name: 'Library', loc: '', clean: 3, flags: [], note: '', user_id: 'someone-else' }],
    });
    await expect(page.locator('.med-schedule-time')).toHaveCount(1);
    await page.click('#tab-restrooms');
    await page.click('[data-report="1"]');
    const small = await page.locator('input:not([type=file]):not([type=range]):not([type=checkbox]), select, textarea')
      .evaluateAll((els) => els.filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16).map((e) => e.id || e.className));
    expect(small).toEqual([]);
  });

  test('a long, unbroken username does not cause horizontal page overflow', async ({ page }) => {
    // profiles.username is capped at 40 chars server-side (DB check
    // constraint) and client-side (maxlength=40), but nothing stops a
    // single unbroken run of characters up to that length - and
    // .profile-username was a flex item with no min-width/overflow-wrap
    // override, so its own min-content width (the whole 40-char run,
    // unbreakable by default) pushed the row - and the page - wider than
    // the viewport instead of wrapping.
    await page.setViewportSize(NARROW_VIEWPORT);
    await mockSupabase(page, {
      profiles: [{ id: 'test-user', username: 'a'.repeat(40), tier: 'free', theme: 'default', is_admin: false }],
    });
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
    await page.click('[data-tab="profile"]');
    await expect(page.locator('#profileUsernameDisplay')).toHaveText('a'.repeat(40));
    expect(await horizontalOverflowPx(page)).toBeLessThanOrEqual(1);
  });
});
