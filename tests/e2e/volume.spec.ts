import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { manyIssues } from '../support/fakeJira';
import { create, expect, test, toReview } from './forge';

// Measures the published limits in a real browser. Needs several GB of memory, so it runs on
// request only: VOLUME=1 npm run test:e2e -- volume
const MB = 1024 * 1024;

test.describe('volume', () => {
  test.skip(!process.env.VOLUME, 'set VOLUME to run');
  test.describe.configure({ timeout: 300_000 });

  for (const [name, issues, fileBytes, filesEach] of [
    ['2,000 work items with a file each', 2000, 50_000, 1],
    ['files of 50 MB up to the 1 GB total', 4, 50 * MB, 5],
  ] as const) {
    test(name, async ({ host, page }) => {
      const data = manyIssues(issues, fileBytes);
      for (const issue of data) {
        const [file] = issue.files!;
        issue.files = Array.from({ length: filesEach }, (_, n) => ({
          ...file,
          id: `${file.id}${n}`,
        }));
      }
      host.use(data);
      const app = await host.open();
      await toReview(app);
      let started = Date.now();
      const lap = () => {
        const seconds = ((Date.now() - started) / 1000).toFixed(1);
        started = Date.now();
        return `${seconds} s`;
      };
      await create(app, 'Volume');
      await expect(app.getByRole('heading', { name: 'The package is complete' })).toBeVisible({
        timeout: 280_000,
      });
      const made = lap();
      const hashes: string[] = [];
      const checks: string[] = [];
      let total = 0;
      for (const button of await app
        .getByRole('button', { name: /^Download (package|part)/ })
        .all()) {
        lap();
        const [file] = await Promise.all([
          page.waitForEvent('download', { timeout: 120_000 }),
          button.click(),
        ]);
        checks.push(lap());
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(await file.path())) {
          hash.update(chunk as Buffer);
          total += (chunk as Buffer).length;
        }
        hashes.push(hash.digest('hex'));
      }
      expect(new Set(hashes).size).toBe(hashes.length);
      expect(total).toBeGreaterThanOrEqual(issues * filesEach * fileBytes);
      console.log(
        `${name}: made in ${made}; ${hashes.length} part(s), ${(total / MB).toFixed(0)} MB; each download checked and started in ${checks.join(', ')}`,
      );
    });
  }
});
