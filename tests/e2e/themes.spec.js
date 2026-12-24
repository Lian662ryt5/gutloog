const { test, expect } = require('@playwright/test');
const { mockSupabase, passConsentAndOnboarding } = require('../fixtures/helpers');

test.describe('theme-color meta tag', () => {
  test('switching themes updates the theme-color meta tag, not just the page itself', async ({ page }) => {
    // Regression: the meta tag was static (#3F6F66, the default theme's
    // --teal) - choosing a different theme changed the page but left the
    // browser chrome/PWA task-switcher tint on the default color regardless.
    await mockSupabase(page, {
      profiles: [{ id: 'test-user', username: null, tier: 'lifetime', theme: 'default', is_admin: false }],
    });
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);

    const initial = await page.locator('meta[name="theme-color"]').getAttribute('content');
    expect(initial).toBe('#3F6F66');

    await page.click('[data-tab="themes"]');
    await page.click('.theme-card[data-theme="ocean"]');
    await expect(page.locator('html')).toHaveClass(/theme-ocean/);
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#2FB8C6');
  });

  test('even a free user previewing a theme updates the meta tag (matches what the page itself shows)', async ({ page }) => {
    await mockSupabase(page);
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);
    await page.click('[data-tab="themes"]');
    await page.click('.theme-card[data-theme="forest"]');
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#4CAF6D');
  });
});
