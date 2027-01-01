import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { AxeBuilder } from '@axe-core/playwright';
import type { FrameLocator, Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { bytesOf, manyIssues } from '../support/fakeJira';
import { create, expect, test, toReview } from './forge';

async function download(page: Page, app: FrameLocator) {
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    app.getByRole('link', { name: 'Download package' }).click(),
  ]);
  const files = new Map(
    Object.entries(unzipSync(await readFile(await file.path()))).map(([path, data]) => [
      path.slice(path.indexOf('/') + 1),
      data,
    ]),
  );
  return { name: file.suggestedFilename(), files, location: await file.path() };
}

async function expectAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .include('iframe')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  expect(
    violations.map(({ id, nodes }) => `${id}: ${nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
}

test('creates, downloads and records a verifiable package', async ({ host, page }) => {
  const app = await host.open();
  await toReview(app);
  await expect(app.getByText('have a security level')).toHaveCount(0);
  await expect(app.getByLabel('Include DEMO-4')).toBeDisabled();
  await app.getByLabel('Include DEMO-6').uncheck();
  await create(app);

  await expect(app.getByRole('heading', { name: 'The package is complete' })).toBeVisible();
  const { name, files, location } = await download(page, app);
  expect(name).toMatch(/\.zip$/);
  const text = (path: string) => new TextDecoder().decode(files.get(path));
  for (const line of text('SHA256SUMS').trim().split('\n')) {
    const [hash, path] = line.split('  ') as [string, string];
    expect(createHash('sha256').update(files.get(path)!).digest('hex')).toBe(hash);
  }
  expect([...files.keys()].filter((path) => path.startsWith('issues/')).sort()).toEqual([
    'issues/DEMO-1.html',
    'issues/DEMO-2.html',
    'issues/DEMO-3.html',
    'issues/DEMO-5.html',
  ]);
  const everything = [...files].map(([path, data]) => path + Buffer.from(data).toString()).join();
  for (const secret of ['INTERNAL', 'rates-internal', 'Penetration', 'DEMO-4', 'DEMO-6']) {
    expect(everything).not.toContain(secret);
  }
  const shown = await app.locator('.checksum').innerText();
  expect(createHash('sha256').update(files.get('manifest.json')!).digest('hex')).toBe(shown.trim());
  const verdict = execFileSync(
    'node',
    ['scripts/verify-package.mjs', location, '--manifest', shown.trim()],
    { encoding: 'utf8' },
  );
  expect(verdict).toMatch(/^Intact: .*COMPLETE/);
  expect(host.workers).toBe(1);

  // The preparer, and only the preparer, learns exactly what was held back.
  const [report] = await Promise.all([
    page.waitForEvent('download'),
    app.getByRole('link', { name: 'Download the internal report' }).click(),
  ]);
  expect(await readFile(await report.path(), 'utf8')).toContain('DEMO-4');

  await app.getByRole('button', { name: 'History' }).click();
  await expect(app.getByRole('cell', { name: /March handover/ })).toBeVisible();
  await expect(app.getByRole('cell', { name: 'Complete' })).toBeVisible();
  // Nothing from the work items may reach storage.
  const stored = JSON.stringify([...host.store.data]);
  for (const content of ['DEMO-1', 'Checkout flow', 'acceptance-report', 'acc-1']) {
    expect(stored).not.toContain(content);
  }
});

test('the package opens offline without running scripts', async ({ host, page, context }) => {
  const app = await host.open();
  await toReview(app);
  await create(app);
  const { files } = await download(page, app);
  const viewer = await context.newPage();
  await viewer.route('**/*', (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname.slice(1));
    const body = files.get(path);
    return body
      ? route.fulfill({ body: Buffer.from(body), contentType: 'text/html' })
      : route.abort();
  });
  await viewer.goto('https://package.invalid/index.html');
  await viewer.getByRole('link', { name: 'DEMO-1' }).first().click();
  await expect(viewer.getByText('Approved in the review on 3 November.')).toBeVisible();
  await expect(viewer.locator('script')).toHaveCount(0);
  const { violations } = await new AxeBuilder({ page: viewer }).analyze();
  expect(violations.map(({ id }) => id)).toEqual([]);
});

test('includes restricted content only when allowed and approved', async ({ host, page }) => {
  await host.store.set('policy', {
    schemaVersion: 1,
    version: 1,
    allowRestricted: true,
    blockedFieldIds: ['priority'],
    maxIssues: 2000,
    maxFileBytes: 50 * 1024 * 1024,
    historyRetentionDays: 90,
    updatedAt: null,
  });
  const app = await host.open();
  await toReview(app);
  await app.getByRole('button', { name: 'Back' }).click();
  await expect(app.getByLabel('Priority')).toBeDisabled();
  await app.getByLabel('Include restricted and internal comments').check();
  await app.getByLabel('Include files from those comments').check();
  await app.getByLabel('Include work items with a security level').check();
  await app.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(app.getByText('This handover includes restricted content')).toBeVisible();
  await create(app);
  const { files } = await download(page, app);
  expect([...files.keys()]).toContain('attachments/DEMO-1/303-rates-internal.xlsx');
  expect(new TextDecoder().decode(files.get('issues/DEMO-1.html'))).toContain('INTERNAL-MARGIN');
  expect([...files.keys()]).toContain('issues/DEMO-4.html');
});

test('stops, continues and packages what was collected', async ({ host, page }) => {
  host.use(manyIssues(12));
  host.fileDelayMs = 400;
  const app = await host.open();
  await toReview(app);
  await create(app);
  await expect(app.getByText('Downloading files')).toBeVisible();
  await app.getByRole('button', { name: 'History' }).click();
  await app.getByRole('button', { name: 'New handover' }).click();
  await app.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(app.getByRole('heading', { name: 'Export stopped' })).toBeFocused();

  await app.getByRole('button', { name: 'Package what was collected' }).click();
  await expect(app.getByRole('heading', { name: 'The package is partial' })).toBeVisible();
  await app.getByRole('button', { name: 'Retry failed items' }).click();
  await expect(app.getByRole('heading', { name: 'The package is complete' })).toBeVisible();
  const { files } = await download(page, app);
  expect([...files.keys()].filter((path) => path.startsWith('attachments/'))).toHaveLength(12);
});

test('retries damaged downloads and lost sessions', async ({ host }) => {
  host.jira.issues[1].files![0].reportedSize = 5;
  const app = await host.open();
  await toReview(app);
  await create(app);
  await expect(app.getByRole('heading', { name: 'The package is partial' })).toBeVisible();
  await expect(app.getByText('Failed', { exact: true })).toBeVisible();

  host.jira.signedOut = true;
  await app.getByRole('button', { name: 'Retry failed items' }).click();
  await expect(app.getByRole('heading', { name: 'Export paused' })).toBeVisible();
  host.jira.signedOut = false;
  delete host.jira.issues[1].files![0].reportedSize;
  // The approved size was the wrong one, so correct metadata is read again.
  host.jira.issues[1].updated = '2026-12-02T09:00:00.000+0000';
  await app.getByRole('button', { name: 'Continue export' }).click();
  await expect(app.getByRole('heading', { name: 'The package is complete' })).toBeVisible();
});

test('asks for a new access check when the package is old', async ({ host, page }) => {
  await page.clock.install();
  const app = await host.open();
  await toReview(app);
  await create(app);
  await expect(app.getByRole('link', { name: 'Download package' })).toBeVisible();
  host.jira.issues[0].onlyFor = ['someone-else'];
  await page.clock.fastForward('31:00');
  await expect(app.getByRole('link', { name: 'Download package' })).toHaveCount(0);
  await app.getByRole('button', { name: 'Check access and rebuild' }).click();
  await expect(app.getByRole('heading', { name: 'The package is partial' })).toBeVisible();
  const { files } = await download(page, app);
  expect([...files.keys()]).not.toContain('issues/DEMO-1.html');
});

test('explains mistakes next to the input', async ({ host }) => {
  const app = await host.open();
  await app.getByRole('button', { name: 'Find work items' }).click();
  await expect(app.getByText('Choose a filter.')).toBeVisible();
  await app.getByRole('radio', { name: 'JQL query' }).check();
  const jql = app.getByLabel('JQL', { exact: true });
  await jql.fill('oops');
  await app.getByRole('button', { name: 'Find work items' }).click();
  await expect(jql).toHaveAccessibleDescription(/'oops' is not valid/);
  await jql.fill('project = EMPTY');
  await app.getByRole('button', { name: 'Find work items' }).click();
  await expect(jql).toHaveAccessibleDescription(/No work items match/);
  await app.getByRole('radio', { name: 'Work item keys' }).check();
  await app.getByLabel('Keys', { exact: true }).fill('DEMO-1, nonsense');
  await app.getByRole('button', { name: 'Find work items' }).click();
  await expect(app.getByLabel('Keys', { exact: true })).toHaveAccessibleDescription(/nonsense/);
  await app.getByLabel('Keys', { exact: true }).fill('DEMO-1 DEMO-999');
  await app.getByRole('button', { name: 'Find work items' }).click();
  await expect(app.getByText(/DEMO-999/)).toBeVisible();
  await app.getByRole('button', { name: 'Review', exact: true }).click();
  await app.getByLabel(/I have checked this selection/).check();
  await app.getByRole('button', { name: 'Create package' }).click();
  await expect(app.getByLabel(/^Title/)).toHaveAccessibleDescription('Enter a title.');
  await expect(app.getByLabel(/^Title/)).toBeFocused();
});

test('starts from the selection in the issue navigator', async ({ host }) => {
  host.moduleKey = 'evidlix-navigator-action';
  host.extension = { type: 'jira:issueNavigatorAction', jql: 'project = DEMO order by key' };
  const app = await host.open();
  await expect(app.getByLabel('JQL', { exact: true })).toHaveValue('project = DEMO order by key');
});

test('saves, applies and deletes presets', async ({ host }) => {
  const app = await host.open();
  await app.getByLabel('Client delivery').check();
  await app.getByRole('button', { name: 'Find work items' }).click();
  await app.getByRole('button', { name: 'Add common fields' }).click();
  await app.getByLabel('Attached files', { exact: true }).check();
  await app.getByLabel('File types').fill('.pdf');
  await app.getByRole('button', { name: 'Review', exact: true }).click();
  await app.getByRole('button', { name: 'Save as preset' }).click();
  await app.getByRole('button', { name: 'Save preset' }).click();
  await expect(app.getByLabel(/Preset name/)).toHaveAttribute('aria-invalid', 'true');
  await app.getByLabel(/Preset name/).fill('Monthly client pack');
  await app.getByRole('button', { name: 'Save preset' }).click();
  await expect(app.getByRole('dialog')).toHaveCount(0);

  await app.getByRole('button', { name: 'Back' }).click();
  await app.getByLabel('Attached files', { exact: true }).uncheck();
  await app.getByRole('button', { name: 'Back' }).click();
  await app.getByLabel('Start from a preset').selectOption({ label: 'Monthly client pack' });
  await expect(app.getByLabel('Client delivery')).toBeChecked();
  await app.getByRole('button', { name: 'Find work items' }).click();
  await expect(app.getByLabel('File types')).toHaveValue('pdf');

  await app.getByRole('button', { name: 'Presets' }).click();
  await app.getByRole('button', { name: 'Delete Monthly client pack' }).click();
  await app.getByRole('button', { name: 'Delete preset' }).click();
  await expect(app.getByText('No presets yet.', { exact: false })).toBeVisible();
  expect(host.store.data.size).toBe(0);
});

test('limits exports without a subscription', async ({ host }) => {
  host.environment = 'PRODUCTION';
  host.use(manyIssues(30));
  const app = await host.open();
  await expect(app.getByText('without a subscription')).toBeVisible();
  await toReview(app);
  await expect(app.getByText('Only the first 10 are included')).toBeVisible();
  await create(app);
  await expect(app.getByRole('heading', { name: 'The package is partial' })).toBeVisible();
});

test('deletes the user’s own data on request', async ({ host }) => {
  const app = await host.open();
  await toReview(app);
  await create(app);
  await expect(app.getByRole('link', { name: 'Download package' })).toBeVisible();
  expect(host.store.data.size).toBe(1);
  await app.getByRole('button', { name: 'Plan and data' }).click();
  await app.getByRole('button', { name: 'Delete my presets and history' }).click();
  await app.getByRole('button', { name: 'Delete my data' }).click();
  await expect(app.getByText('Your presets and history were deleted')).toBeVisible();
  expect(host.store.data.size).toBe(0);
});

test('administrators set rules and delete all data', async ({ host, page }) => {
  host.adminPage();
  const app = await host.open();
  await app.getByLabel(/Let people include restricted content/).check();
  await app.getByLabel('Budget').check();
  await app.getByLabel('Largest file (MB)').fill('900');
  await app.getByRole('button', { name: 'Save rules' }).click();
  await expect(app.getByLabel('Largest file (MB)')).toHaveAccessibleDescription(/1 to 50 MB/);
  await app.getByLabel('Largest file (MB)').fill('20');
  await app.getByRole('button', { name: 'Save rules' }).click();
  await expect(app.getByText('Rules saved')).toBeVisible();
  expect(host.store.data.get('policy')).toMatchObject({
    allowRestricted: true,
    blockedFieldIds: ['customfield_10020'],
    maxFileBytes: 20 * 1024 * 1024,
  });
  await expectAccessible(page);

  await app.getByRole('button', { name: 'Delete all data' }).click();
  const dialog = app.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Delete all data' }).click();
  await expect(dialog.getByLabel(/Type DELETE/)).toHaveAccessibleDescription(/Type DELETE/);
  await dialog.getByLabel(/Type DELETE/).fill('DELETE');
  await dialog.getByRole('button', { name: 'Delete all data' }).click();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(app.getByLabel(/Let people include restricted content/)).not.toBeChecked();
  expect(host.store.data.size).toBe(0);
});

test('recovers when the backend is unavailable at start', async ({ host }) => {
  host.store.failing = true;
  const app = await host.open();
  await expect(app.getByText('Evidlix could not start')).toBeVisible();
  await expect(app.getByText(/Reference for support/)).toBeVisible();
  await expect(app.getByText('SENSITIVE')).toHaveCount(0);
  host.store.failing = false;
  await app.getByRole('button', { name: 'Try again' }).click();
  await expect(app.getByRole('heading', { name: 'Choose work items' })).toBeVisible();
});

test('works with the keyboard alone', async ({ host, page }) => {
  const app = await host.open();
  await expect(app.getByRole('heading', { name: 'Choose work items' })).toBeFocused();
  const press = async (...keys: string[]) => {
    for (const key of keys) await page.keyboard.press(key);
  };
  await press('Tab', 'ArrowRight');
  await expect(app.getByRole('radio', { name: 'JQL query' })).toBeChecked();
  await press('Tab');
  await page.keyboard.type('project = DEMO');
  await press('Tab', 'Enter');
  await expect(app.getByRole('heading', { name: 'Choose what to include' })).toBeFocused();
  await press('Tab', 'Enter');
  await expect(app.getByText('6 fields selected')).toBeVisible();
  await app.getByRole('button', { name: 'Review', exact: true }).press('Enter');
  await app.getByLabel(/^Title/).press('a');
  await app.getByLabel(/I have checked this selection/).press('Space');
  await app.getByRole('button', { name: 'Save as preset' }).press('Enter');
  await expect(app.getByRole('dialog')).toBeVisible();
  await press('Escape');
  await expect(app.getByRole('dialog')).toHaveCount(0);
  await expect(app.getByRole('button', { name: 'Save as preset' })).toBeFocused();
  await app.getByRole('button', { name: 'Create package' }).press('Enter');
  await expect(app.getByRole('link', { name: 'Download package' })).toBeVisible();
});

for (const dark of [false, true]) {
  for (const width of [1280, 360]) {
    test(`is accessible in every view (${dark ? 'dark' : 'light'}, ${width} px)`, async ({
      host,
      page,
    }) => {
      test.slow();
      await page.setViewportSize({ width, height: 800 });
      host.dark = dark;
      host.jira.issues[0].files!.push({
        id: '399',
        filename: 'x.pdf',
        bytes: bytesOf('x'),
        reportedSize: 9,
      });
      const app = await host.open();
      const check = async () => {
        await expectAccessible(page);
        const overflow = await app
          .locator('html')
          .evaluate((root) => root.scrollWidth - root.clientWidth);
        expect(overflow).toBe(0);
      };
      await expect(app.getByLabel('Client delivery')).toBeVisible();
      await check();
      await toReview(app);
      await app.locator('details').first().locator('summary').click();
      await check();
      await app.getByRole('button', { name: 'Back' }).click();
      await check();
      await app.getByRole('button', { name: 'Review', exact: true }).click();
      await create(app);
      await expect(app.getByRole('link', { name: 'Download package' })).toBeVisible();
      await check();
      for (const view of ['History', 'Presets', 'Plan and data', 'Help']) {
        await app.getByRole('button', { name: view, exact: true }).click();
        await expect(app.getByRole('heading', { level: 1, name: view })).toBeFocused();
        await check();
      }
    });
  }
}

test('handles a large export in the browser', async ({ host, page }) => {
  test.setTimeout(120_000);
  host.use(manyIssues(500, 20_000));
  const app = await host.open();
  await toReview(app);
  await create(app);
  await expect(app.getByRole('heading', { name: 'The package is complete' })).toBeVisible({
    timeout: 90_000,
  });
  const { files } = await download(page, app);
  expect([...files.keys()].filter((path) => path.startsWith('attachments/'))).toHaveLength(500);
});
