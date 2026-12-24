const { test, expect } = require('@playwright/test');
const { mockSupabase, passConsentAndOnboarding } = require('../fixtures/helpers');

test.describe('tab navigation', () => {
  test('inactive tabpages carry the hidden attribute, not just a CSS class', async ({ page }) => {
    // Regression guard: switchTab() used to rely entirely on the .active
    // CSS class for visibility. Both the active and an inactive page now
    // get an explicit [hidden] toggle too, as a defense-in-depth measure
    // (and so the page is correctly hidden even if styles.css fails to
    // load) - this confirms the two never drift apart.
    await mockSupabase(page);
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);

    await expect(page.locator('#page-home')).toBeVisible();
    await expect(page.locator('#page-home')).not.toHaveAttribute('hidden', '');
    await expect(page.locator('#page-log')).toHaveAttribute('hidden', '');

    await page.click('[data-tab="log"]');
    await expect(page.locator('#page-log')).toBeVisible();
    await expect(page.locator('#page-log')).not.toHaveAttribute('hidden', '');
    await expect(page.locator('#page-home')).toHaveAttribute('hidden', '');
  });

  test('the "Log food" card on Home scrolls to and focuses the food section, not just the top of the Log tab', async ({ page }) => {
    await mockSupabase(page);
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);

    await page.click('[aria-label="Log food"]');
    await expect(page.locator('.tabbtn.active')).toHaveText('Log');
    await expect(page.locator('#scanBarcodeBtn')).toBeFocused();
    await expect(page.locator('#foodSection')).toBeInViewport();
  });

  test('the "Log a visit" card (no data-focus) still just lands on the Log tab', async ({ page }) => {
    await mockSupabase(page);
    await page.goto('/index.html');
    await passConsentAndOnboarding(page);

    await page.click('[aria-label="Log a visit"]');
    await expect(page.locator('.tabbtn.active')).toHaveText('Log');
  });
});
