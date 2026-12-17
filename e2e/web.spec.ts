import { expect, test, type Page } from '@playwright/test';

/**
 * Static-site smoke tests for the DeskSpawn marketing site.
 *
 * Uses Playwright's own Chromium via the page fixture. Start the site with
 * `pnpm --filter web dev --port 5178` before running this suite.
 */

const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:5178';
const BRAND = 'DeskSpawn';
const STORE_URL = 'https://apps.microsoft.com/detail/9ntl90c2lxm1';

async function expectLanding(page: Page) {
  await expect(page.getByText(BRAND, { exact: true }).first()).toBeVisible();
}

test.describe('marketing site', () => {
  test('renders the landing page with store and GitHub links', async ({ page }) => {
    await page.goto(`${BASE_URL}/`);

    await expectLanding(page);
    await expect(page.locator(`a[href="${STORE_URL}"]`).first()).toBeVisible();
    await expect(
      page.locator('a[href^="https://github.com/shira022/deskspawn"]').first(),
    ).toBeVisible();
  });

  test('the retired /app path falls back to the landing page', async ({ page }) => {
    await page.goto(`${BASE_URL}/app`);

    await expectLanding(page);
    expect(new URL(page.url()).pathname).toBe('/');
  });

  test('?page=app falls back to / with the query cleared', async ({ page }) => {
    await page.goto(`${BASE_URL}/?page=app`);

    await expectLanding(page);
    const url = new URL(page.url());
    expect(url.pathname).toBe('/');
    expect(url.search).toBe('');
  });

  test('loads without console errors', async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      if (/favicon|\.ico\b|net::ERR_|Failed to load resource/i.test(text)) return;
      consoleErrors.push(text);
    });

    await page.goto(`${BASE_URL}/`);
    await expectLanding(page);

    expect(consoleErrors).toEqual([]);
  });
});
