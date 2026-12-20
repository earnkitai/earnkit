import { test, expect } from '@playwright/test';

test('home renders the nav on desktop', async ({ page }) => {
  const res = await page.goto('/');
  expect(res?.status()).toBe(200);
  const nav = page.getByRole('navigation').first();
  await expect(nav.getByRole('link', { name: 'Find creators' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Docs' })).toBeVisible();
  await expect(nav.getByRole('button', { name: /Continue with/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Know your worth.' })).toBeVisible();
});

test('nav collapses to logo plus menu icon at 390x844', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const nav = page.getByRole('navigation').first();
  await expect(nav.getByRole('img', { name: 'EarnKit' })).toBeVisible();
  await expect(nav.getByRole('button', { name: 'Menu' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Find creators' })).toBeHidden();
  await expect(nav.getByRole('button', { name: /Continue with/ })).toBeHidden();
});
