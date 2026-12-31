import { test, expect } from '@playwright/test';
import { seed } from './helpers/seed';

test.describe.configure({ mode: 'serial' });

test('empty database shows the first-creators copy', async ({ page }) => {
  await seed(false);
  await page.goto('/creators');
  await expect(page.getByText('The first creators are joining now.')).toBeVisible();
  await page.getByRole('link', { name: 'Get paid to post' }).click();
  await expect(page).toHaveURL('/creators/join');
});

test.describe('with creators', () => {
  test.beforeAll(async () => {
    await seed(true);
  });

  test('"/" focuses search, typing filters, chips filter, cards link', async ({ page }) => {
    await page.goto('/creators');
    const search = page.getByRole('searchbox', { name: 'Search creators or type an @handle' });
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

  test('one h1 with the headline, no Find creators heading', async ({ page }) => {
    await page.goto('/creators');
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('h1')).toHaveText('Who do you want posting about you?');
    await expect(page.getByRole('heading', { name: 'Find creators' })).toHaveCount(0);
  });

  test('title, search and chips share one centred column', async ({ page }) => {
    await page.goto('/creators');
    const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
    const search = await box('.fsearch');
    const chips = await box('.fchips');
    const title = await box('.ftitle');
    const centre = (b: { x: number; width: number }) => b.x + b.width / 2;
    expect(search.width).toBe(640);
    expect(Math.abs(centre(search) - centre(chips))).toBeLessThan(1.5);
    expect(Math.abs(centre(search) - centre(title))).toBeLessThan(1.5);
    expect(Math.abs(centre(search) - (page.viewportSize()!.width / 2))).toBeLessThan(1.5);
  });
});
