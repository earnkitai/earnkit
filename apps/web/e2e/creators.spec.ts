import { test, expect } from '@playwright/test';
import { seed } from './helpers/seed';

test.describe.configure({ mode: 'serial' });

test('empty database shows the first-creators copy', async ({ page }) => {
  await seed(false);
  await page.goto('/creators');
  await expect(page.getByText('The first creators are joining now.')).toBeVisible();
  await page.getByRole('link', { name: 'See what yours is worth' }).click();
  await expect(page).toHaveURL('/');
});

test.describe('with creators', () => {
  test.beforeAll(async () => {
    await seed(true);
  });

  test('"/" focuses search, typing filters, chips filter, cards link', async ({ page }) => {
    await page.goto('/creators');
    const search = page.getByRole('searchbox', { name: 'What are you promoting?' });
    await expect(page.getByRole('link', { name: /Tom Reyes/ })).toBeVisible();
    await expect(page.getByText('Not Live')).toHaveCount(0);

    // "/" is handled by a client listener: press it only once the page is hydrated.
    await expect(search).toHaveAttribute('data-ready', '1');
    await page.keyboard.press('/');
    await expect(search).toBeFocused();
    await page.keyboard.type('dev');
    await expect(page.getByRole('link', { name: /Tom Reyes/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /Maya Chen/ })).toHaveCount(0);
    // "/" while typing is just a character
    await page.keyboard.type('/');
    await expect(search).toHaveValue('dev/');

    await page.keyboard.press('Backspace');
    await search.fill('zzzz');
    await expect(page.getByText('No one matches that yet.')).toBeVisible();
    await search.fill('');
    await page.getByRole('button', { name: 'AI', exact: true }).click();
    await expect(page.getByRole('link', { name: /Maya Chen/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /Ravi Shah/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /Tom Reyes/ })).toHaveCount(0);

    const card = page.getByRole('link', { name: /Maya Chen/ });
    await expect(card).toHaveAttribute('href', '/@maya_builds');
    await expect(card).toContainText('See a post');
    await expect(card).toContainText('$180');
  });

  test('api validates input', async ({ request }) => {
    const ok = await request.get('/api/creators?topic=AI');
    expect(ok.status()).toBe(200);
    expect(ok.headers()['cache-control']).toContain('no-store');
    expect((await ok.json()).length).toBe(2);
    expect((await request.get('/api/creators?topic=Nope')).status()).toBe(400);
    expect((await request.get('/api/creators?q=' + 'a'.repeat(61))).status()).toBe(400);
  });

  test('the offer box sits above the search, both centred', async ({ page }) => {
    await page.goto('/creators');
    const offer = (await page.getByRole('search', { name: 'Who do you want posting about you?' }).boundingBox())!;
    const search = (await page.locator('.fsearch').boundingBox())!;
    expect(offer.y + offer.height).toBeLessThan(search.y);
    expect(Math.abs(offer.x + offer.width / 2 - (search.x + search.width / 2))).toBeLessThan(1.5);
  });

  test('title, search and chips share one centred column', async ({ page }) => {
    await page.goto('/creators');
    const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
    const search = await box('.fsearch');
    const chips = await box('.fchips');
    const title = await box('.fblock:not(.fofr) .ftitle');
    const centre = (b: { x: number; width: number }) => b.x + b.width / 2;
    expect(search.width).toBe(640);
    expect(Math.abs(centre(search) - centre(chips))).toBeLessThan(1.5);
    expect(Math.abs(centre(search) - centre(title))).toBeLessThan(1.5);
    expect(Math.abs(centre(search) - (page.viewportSize()!.width / 2))).toBeLessThan(1.5);
  });
});
