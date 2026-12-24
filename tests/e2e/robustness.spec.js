const { test, expect } = require('@playwright/test');
const fs = require('fs');
const { mockSupabase, mockJsPDF, passConsentAndOnboarding, isoAt } = require('../fixtures/helpers');

// After a reload the service worker would fetch the Supabase library itself,
// past the fake backend.
test.use({ serviceWorkers: 'block' });

let nextId = 1;
const stool = (ts, extra = {}) => ({ id: nextId++, user_id: 'test-user', ts, kind: 'stool', type: 4, tags: [], pain: 0, note: '', ...extra });
const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function open(page, tables = {}) {
  await mockSupabase(page, tables);
  await page.goto('/index.html');
  await passConsentAndOnboarding(page);
}

test.describe('sign-in safety', () => {
  test('a saved login that cannot refresh is never replaced by a new empty account', async ({ page }) => {
    await page.addInitScript(() => { window.__sessionRefreshFails = true; });
    await open(page, { entries: [stool(isoAt(0))] });
    await expect(page.locator('#recentActivityList')).toContainText('Could not load your entries');
    expect(await page.evaluate(() => window.__signInAnonymouslyCalls)).toBe(0);

    // And it recovers by itself once the connection does.
    await page.evaluate(() => { window.__sessionRefreshFails = false; window.dispatchEvent(new Event('online')); });
    await expect(page.locator('#recentActivityList')).toContainText('Type 4');
  });

  test('an entry saved while the login cannot refresh is queued, not lost', async ({ page }) => {
    await open(page);
    await page.evaluate(() => { window.__sessionRefreshFails = true; });
    await page.click('#tab-log');
    await page.click('.btype[data-n="3"]');
    await page.click('#saveBtn');
    await expect(page.locator('#logList')).toContainText('Pending sync');
    expect(await page.evaluate(() => window.__fakeTables.entries.length)).toBe(0);
  });

  test('someone with a saved email can sign in on a new device', async ({ page }) => {
    await open(page);
    await page.click('#showSignInBtn');
    await page.fill('#signInEmailInput', 'sam@example.com');
    await page.click('#signInSendBtn');
    await expect(page.locator('#emailBannerSlot')).toContainText('Check your inbox');
    const req = await page.evaluate(() => window.__otpRequest);
    expect(req.email).toBe('sam@example.com');
    expect(req.options.shouldCreateUser).toBe(false);
    await page.fill('#signInCodeInput', '123456');
    await Promise.all([page.waitForEvent('load'), page.click('#signInCodeBtn')]);
    expect(JSON.parse(await page.evaluate(() => sessionStorage.getItem('verifiedOtp')))).toMatchObject({ email: 'sam@example.com', token: '123456' });
  });

  test('signing in warns first when this device has entries, and Cancel sends nothing', async ({ page }) => {
    await open(page, { entries: [stool(isoAt(0))] });
    await expect(page.locator('#recentActivityList')).toContainText('Type 4');
    let message = '';
    page.on('dialog', (d) => { message = d.message(); d.dismiss(); });
    await page.click('#showSignInBtn');
    await page.fill('#signInEmailInput', 'sam@example.com');
    await page.click('#signInSendBtn');
    expect(message).toContain('will not be moved across');
    expect(await page.evaluate(() => window.__otpRequest)).toBeUndefined();
  });
});

test.describe('failed loads are never shown as "nothing logged"', () => {
  test('log, home, trends and calendar all say the load failed', async ({ page }) => {
    await page.addInitScript(() => { window.__failTables = ['entries']; });
    await open(page, { entries: [stool(isoAt(0))] });
    await expect(page.locator('#recentActivityList')).toContainText('Could not load');
    await expect(page.locator('#todaySummary')).toContainText('—');
    await page.click('#tab-log');
    await expect(page.locator('#logList')).toContainText('Could not load your entries');
    await page.click('#tab-trends');
    await expect(page.locator('#trendChart')).toContainText('Could not load');
    await expect(page.locator('#heatmapGrid')).toContainText('Could not load this month');
    await page.click('#tab-log');
    await page.evaluate(() => { window.__failTables = []; });
    await page.click('#retryEntriesBtn');
    await expect(page.locator('#logList')).toContainText('Type 4');
  });

  test('entries saved offline are still listed after a reload', async ({ page, context }) => {
    await open(page);
    await page.click('#tab-log');
    await context.setOffline(true);
    await page.click('.btype[data-n="6"]');
    await page.click('#saveBtn');
    await expect(page.locator('#logList')).toContainText('Pending sync');
    // Reload with the server still unreachable, so the entry stays queued.
    await page.evaluate(() => { window.__failTables = ['entries']; });
    await context.setOffline(false);
    await page.addInitScript(() => { window.__failTables = ['entries']; });
    await page.reload();
    await page.click('#tab-log');
    await expect(page.locator('#logList')).toContainText('Type 6');
    await expect(page.locator('#logList')).toContainText('Pending sync');
  });
});

test.describe('accuracy with a lot of history', () => {
  test('the streak is right past the 1000-row limit of one request', async ({ page }) => {
    const entries = [];
    for (let day = 149; day >= 0; day--) for (let n = 0; n < 10; n++) entries.push(stool(isoAt(day, 1 + n)));
    await page.clock.setFixedTime(new Date(new Date().setHours(23, 0, 0, 0)));
    await open(page, { entries });
    await expect(page.locator('#heroStreakN')).toHaveText('150');
  });

  test('spots nobody has rated are listed after rated ones', async ({ page }) => {
    await open(page, { restrooms: [
      { id: 1, name: 'Unrated', loc: '', clean: null, flags: [], note: '' },
      { id: 2, name: 'Five stars', loc: '', clean: 5, flags: [], note: '' },
    ] });
    await page.click('#tab-restrooms');
    await expect(page.locator('#restList .rname').first()).toHaveText('Five stars');
  });
});

test.describe('state that used to go stale', () => {
  test('the calendar shows a new entry straight away', async ({ page }) => {
    await open(page);
    await page.click('#tab-log');
    await page.click('.btype[data-n="4"]');
    await page.click('#saveBtn');
    await expect(page.locator('#logList')).toContainText('Type 4');
    await page.click('#tab-trends');
    await expect(page.locator('#heatmapGrid .hm-mild')).toHaveCount(1);
  });

  test('left open overnight, the check-in and report move on to the new day', async ({ page }) => {
    const day1 = new Date(2026, 5, 15, 20), day2 = new Date(2026, 5, 16, 8);
    await page.clock.setFixedTime(day1);
    await open(page, { daily_checkins: [{ user_id: 'test-user', checkin_date: localDay(day1), wellness: 8, stress: 2, sleep_hours: 7, weight_kg: 70, temp_c: null }] });
    await expect(page.locator('#weightKgInput')).toHaveValue('70');
    await expect(page.locator('#reportToInput')).toHaveValue('2026-06-15');
    await page.clock.setFixedTime(day2);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.locator('#weightKgInput')).toHaveValue('');
    await expect(page.locator('#saveCheckinBtn')).toHaveText('Save check-in');
    await expect(page.locator('#reportToInput')).toHaveValue('2026-06-16');
  });

  test('saving a check-in after a failed load keeps the numbers saved earlier that day', async ({ page }) => {
    await page.addInitScript(() => { window.__failTables = ['daily_checkins']; });
    await open(page, { daily_checkins: [{ user_id: 'test-user', checkin_date: localDay(new Date()), wellness: 8, stress: 2, sleep_hours: 7, weight_kg: 70, temp_c: null }] });
    await page.locator('#stressSlider').fill('9');
    await page.evaluate(() => { window.__failTables = []; });
    await page.click('#saveCheckinBtn');
    await expect(page.locator('#checkinStatus')).toHaveText('Check-in saved.');
    const row = await page.evaluate(() => window.__fakeTables.daily_checkins[0]);
    expect(row).toMatchObject({ wellness: 8, stress: 9, sleep_hours: 7, weight_kg: 70 });
  });

  test('saving an entry leaves a half-filled restroom form and the report range alone', async ({ page }) => {
    await open(page);
    await page.click('#tab-restrooms');
    await page.click('#restFlags .toggle >> nth=0');
    await page.click('#tab-log');
    await page.click('.btype[data-n="4"]');
    await page.click('[data-tag="blood"]');
    await page.click('#saveBtn');
    await expect(page.locator('#saveBtn')).toBeDisabled();
    await expect(page.locator('[data-tag="blood"]')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.btype[data-n="4"]')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#restFlags .toggle').first()).toHaveClass(/\bon\b/);
    await expect(page.locator('#reportPresets [data-preset="90"]')).toHaveClass(/\bon\b/);
  });
});

test.describe('medication doses', () => {
  const medications = [{ id: 7, user_id: 'test-user', name: 'Mesalazine', dose: '500mg', times_per_day: 1, active: true, schedule: ['09:00'], created_at: isoAt(20) }];

  test('a mis-tapped dose can be undone', async ({ page }) => {
    await open(page, { medications });
    await page.click('#tab-log');
    await page.click('[data-take="7"]');
    await expect(page.locator('#medicationTrackerList')).toContainText('last taken just now');
    await page.click('[data-undodose="7"]');
    await expect(page.locator('#medicationTrackerList')).toContainText('not taken yet');
    expect(await page.evaluate(() => window.__fakeTables.medication_doses.length)).toBe(0);
  });

  test('tracked doses and check-ins are in the doctor report and the CSV export', async ({ page }) => {
    await mockJsPDF(page);
    await open(page, {
      medications, entries: [stool(isoAt(1), { note: '=1+1' })],
      medication_doses: [{ id: 1, user_id: 'test-user', medication_id: 7, taken_at: isoAt(1), skipped: false }],
      daily_checkins: [{ user_id: 'test-user', checkin_date: localDay(new Date(Date.now() - 864e5)), wellness: 6, stress: 3, sleep_hours: 7.5, weight_kg: null, temp_c: null }],
    });
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#exportBtn')]);
    const csv = fs.readFileSync(await download.path(), 'utf8');
    expect(csv).toContain('Mesalazine 500mg');
    expect(csv).toContain('Wellness 6/10; Stress 3/10; Sleep 7.5h');
    expect(csv).toContain(`"'=1+1"`); // not runnable as a spreadsheet formula

    await page.click('#tab-trends');
    await page.click('#generateReportBtn');
    await expect(page.locator('#reportStatus')).toContainText('Report downloaded.');
    const text = await page.evaluate(() => window.__lastPdf.text.join('\n'));
    expect(text).toContain('Medication log (1)');
    expect(text).toContain('Mesalazine 500mg');
  });
});

test.describe('device features', () => {
  test('cancelling the scanner while the camera prompt is open releases the camera', async ({ page }) => {
    await page.addInitScript(() => {
      window.BarcodeDetector = class { detect() { return Promise.resolve([]); } };
      window.__stopped = 0;
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
        getUserMedia: () => new Promise((r) => { window.__grantCamera = () => r({ getTracks: () => [{ stop: () => { window.__stopped++; } }] }); }),
      } });
    });
    await open(page);
    await page.click('#tab-log');
    await page.click('#scanBarcodeBtn');
    await page.click('#scanClose');
    await page.evaluate(() => window.__grantCamera());
    await expect.poll(() => page.evaluate(() => window.__stopped)).toBe(1);
  });

  test('if the browser blocks the Maps tab, a link to it is shown', async ({ page, context }) => {
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 52.48, longitude: -1.9 });
    await page.addInitScript(() => { window.open = () => null; });
    await open(page);
    await page.click('#tab-restrooms');
    await page.click('#findNearbyBtn');
    await expect(page.locator('#nearbyStatus a')).toHaveAttribute('href', /google\.com\/maps.*52\.48/);
  });

  test('the moderation queue shows real report dates', async ({ page }) => {
    await open(page, {
      profiles: [{ id: 'test-user', tier: 'free', is_admin: true }],
      restrooms: [{ id: 5, name: 'Spot', loc: '', clean: 1, flags: [], hidden: true }],
      restroom_reports: [{ id: 1, restroom_id: 5, reason: 'spam', user_id: 'x', created_at: '2026-06-15T12:00:00Z' }],
    });
    await page.click('#tab-admin');
    await expect(page.locator('#adminQueueList')).toContainText('Jun 15');
    await expect(page.locator('#adminQueueList')).not.toContainText('Invalid Date');
  });
});
