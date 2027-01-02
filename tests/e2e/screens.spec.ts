import { create, expect, test, toReview } from './forge';

// Draft listing images from synthetic data: SCREENS=<folder> npm run test:e2e -- screens
const folder = process.env.SCREENS;

test.describe('screens', () => {
  test.skip(!folder, 'set SCREENS to a folder');
  test.use({ viewport: { width: 920, height: 450 }, deviceScaleFactor: 2 });

  for (const dark of [false, true]) {
    test(dark ? 'dark' : 'light', async ({ host, page }) => {
      host.dark = dark;
      const shot = (name: string) =>
        page.screenshot({ path: `${folder}/${dark ? 'dark' : 'light'}-${name}.png` });
      const app = await host.open();
      await expect(app.getByLabel('Client delivery')).toBeVisible();
      await app.getByLabel('Client delivery').check();
      await shot('1-work-items');
      await app.getByRole('button', { name: 'Find work items' }).click();
      await app.getByRole('button', { name: 'Add common fields' }).click();
      await shot('2-content');
      await app.getByRole('button', { name: 'Back' }).click();
      await toReview(app);
      await shot('3-review');
      await create(app);
      await expect(app.getByRole('button', { name: 'Download package' })).toBeVisible();
      await shot('4-package');
      await page.setViewportSize({ width: 920, height: 1500 });
      await shot('4-package-full');
      await app.getByRole('button', { name: 'New handover' }).last().click();
      await toReview(app);
      await shot('3-review-full');
      await app.getByRole('button', { name: 'Back' }).click();
      await shot('2-content-full');
      await app.getByRole('button', { name: 'History' }).click();
      await app.getByText('Packages and sharing').first().click();
      await page.setViewportSize({ width: 920, height: 1000 });
      await shot('5-history');
      await app.getByRole('button', { name: 'Help' }).click();
      await shot('6-help');
    });
  }
});
