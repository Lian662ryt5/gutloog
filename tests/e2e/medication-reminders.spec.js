const { test, expect } = require('@playwright/test');
const { mockSupabase, passConsentAndOnboarding } = require('../fixtures/helpers');

const at = (h, m = 0) => new Date(2026, 5, 10, h, m, 0, 0);
const MED = { id: 1, user_id: 'test-user', name: 'Mesalazine', dose: '800mg', times_per_day: 1, active: true, schedule: ['09:00'], created_at: at(7).toISOString() };

// viaServiceWorker: also make `new Notification()` throw, as Chrome on Android does.
async function setup(page, { now, permission = 'granted', doses = [], viaServiceWorker = false }) {
  await page.clock.install({ time: now });
  await mockSupabase(page, { medications: [MED], medication_doses: doses });
  await page.addInitScript(({ permission, viaServiceWorker }) => {
    window.__shown = [];
    const show = (title, options) => window.__shown.push({ title, body: options.body });
    window.Notification = class {
      static permission = permission;
      static async requestPermission() { window.Notification.permission = 'granted'; return 'granted'; }
      constructor(title, options) {
        if (viaServiceWorker) throw new TypeError('Illegal constructor');
        show(title, options);
      }
    };
    navigator.serviceWorker.getRegistration = async () =>
      viaServiceWorker ? { active: true, showNotification: async (t, o) => show(t, o) } : undefined;
  }, { permission, viaServiceWorker });
  await page.goto('/index.html');
}
const shown = (page) => page.evaluate(() => window.__shown);

test.describe('medication reminders', () => {
  test('a dose coming due while the app is open notifies once, not on every tick', async ({ page }) => {
    await setup(page, { now: at(8, 58) });
    await page.clock.runFor(30000);
    expect(await shown(page)).toHaveLength(0);

    await page.clock.runFor(2 * 60000);
    await expect.poll(() => shown(page)).toHaveLength(1);
    expect((await shown(page))[0].body).toContain('Mesalazine (800mg) was due at 09:00');

    await page.clock.runFor(5 * 60000);
    expect(await shown(page)).toHaveLength(1);
    const log = await page.evaluate(() => window.__fakeTables.medication_reminder_log);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ medication_id: 1, fire_date: '2026-06-10', fire_time: '09:00' });
  });

  test('uses the service worker where the Notification constructor is not allowed (Android)', async ({ page }) => {
    await setup(page, { now: at(9, 5), viaServiceWorker: true });
    await expect.poll(() => shown(page)).toHaveLength(1);
  });

  for (const [label, when] of [['shortly before', at(8, 40)], ['after', at(9, 2)]]) {
    test(`a dose logged ${label} its slot suppresses the reminder`, async ({ page }) => {
      await setup(page, { now: at(9, 5), doses: [{ id: 1, user_id: 'test-user', medication_id: 1, taken_at: when.toISOString(), skipped: false }] });
      await page.clock.runFor(2 * 60000);
      expect(await shown(page)).toHaveLength(0);
    });
  }

  test('a slot more than an hour old is not nagged about', async ({ page }) => {
    await setup(page, { now: at(10, 5) });
    await page.clock.runFor(2 * 60000);
    expect(await shown(page)).toHaveLength(0);
  });

  test('nothing fires until the Profile button grants permission, then checks start', async ({ page }) => {
    await setup(page, { now: at(9, 5), permission: 'default' });
    await page.clock.runFor(2 * 60000);
    expect(await shown(page)).toHaveLength(0);

    await passConsentAndOnboarding(page);
    await page.click('[data-tab="profile"]');
    await page.click('#enableMedicationNotificationsBtn');
    await expect(page.locator('#medicationReminderStatusSlot')).toContainText('Medication notifications enabled');
    await expect(page.locator('#enableMedicationNotificationsBtn')).toBeHidden();
    await expect.poll(() => shown(page)).toHaveLength(1);
  });
});
