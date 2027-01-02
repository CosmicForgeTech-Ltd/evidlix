import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { test as base, expect, type FrameLocator, type Page } from '@playwright/test';
import { createService } from '../../src/service';
import type { ApiName } from '../../src/shared/types';
import { demoProject } from '../support/demoData';
import { FakeJira, type FakeIssue } from '../support/fakeJira';
import { MemoryStore } from '../support/memoryStore';

const DIST = join(import.meta.dirname, '../../static/app/dist');
const ORIGIN = 'https://forge.invalid';
const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
};

/** The default policy of a Forge app that requests no exceptions (@forge/csp). */
const POLICY = [
  "default-src 'self'",
  "frame-src 'self'",
  "font-src 'self' data:",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "connect-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "form-action 'self'",
  'sandbox allow-popups allow-popups-to-escape-sandbox allow-downloads allow-forms allow-modals allow-pointer-lock allow-same-origin allow-scripts',
].join('; ');

interface BridgeCall {
  functionKey?: string;
  payload?: unknown;
  restPath?: string;
  fetchRequestInit?: { method?: string; body?: string | null };
}

/**
 * Runs the production build the way Jira does: in a sandboxed frame, under the
 * default content policy, talking to the host only through the Forge bridge.
 * The real backend service answers `invoke`; a synthetic Jira answers requests.
 */
export class ForgeHost {
  jira = new FakeJira(demoProject());
  store = new MemoryStore();
  environment = 'DEVELOPMENT';
  license: unknown = undefined;
  extension: Record<string, unknown> = { type: 'jira:globalPage' };
  moduleKey = 'evidlix-global-page';
  exportsPaused = false;
  accountId = 'acc-1';
  dark = false;
  /** Delay for file downloads, to observe a run in progress. */
  fileDelayMs = 0;
  /** Everything that must stay empty: policy violations, errors, outside calls. */
  problems: string[] = [];
  workers = 0;

  constructor(readonly page: Page) {}

  private service = () =>
    createService({
      store: this.store,
      isJiraAdmin: () => Promise.resolve(this.jira.admin),
      licenseOverride: () => undefined,
      exportsPaused: () => this.exportsPaused,
      now: () => new Date(),
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      log: () => undefined,
    });

  private async bridge(command: string, call: BridgeCall = {}): Promise<unknown> {
    switch (command) {
      case 'getContext':
        return {
          accountId: this.accountId,
          cloudId: 'cloud-1',
          moduleKey: this.moduleKey,
          environmentType: this.environment,
          extension: this.extension,
        };
      case 'enableTheming':
        return this.dark;
      case 'invoke':
        return this.service().invoke(call.functionKey as ApiName, call.payload, {
          accountId: this.accountId,
          cloudId: 'cloud-1',
          installContext: 'ari:cloud:jira::site/cloud-1',
          environmentType: this.environment,
          license: this.license,
        });
      case 'fetchProduct': {
        const { restPath = '', fetchRequestInit = {} } = call;
        if (this.fileDelayMs && restPath.includes('/attachment/content/')) {
          await new Promise((resolve) => setTimeout(resolve, this.fileDelayMs));
        }
        const result = this.jira.handle(
          fetchRequestInit.method ?? 'GET',
          restPath,
          fetchRequestInit.body || null,
        );
        if (result === 'network') throw new Error('network');
        return {
          status: result.status,
          statusText: '',
          headers: result.headers,
          isAttachment: result.binary,
          body: Buffer.from(result.body).toString(result.binary ? 'base64' : 'utf8'),
        };
      }
      default:
        return undefined;
    }
  }

  async open(): Promise<FrameLocator> {
    const { page } = this;
    page.on('pageerror', (error) => this.problems.push(`error: ${error.message}`));
    page.on('console', (message) => {
      // Chromium comments on the sandbox flags Forge itself sets.
      if (message.text().includes('can escape its sandboxing')) return;
      if (message.type() === 'error' || message.type() === 'warning') {
        this.problems.push(`console: ${message.text()}`);
      }
    });
    page.on('worker', () => (this.workers += 1));
    await page.exposeFunction('__evidlixHost', (command: string, call?: BridgeCall) =>
      this.bridge(command, call),
    );
    await page.addInitScript(() => {
      const scope = globalThis as unknown as {
        __bridge: unknown;
        __evidlixHost: (command: string, call: unknown) => Promise<unknown>;
      };
      scope.__bridge = {
        callBridge: async (command: string, call: unknown) => {
          const answer = await scope.__evidlixHost(command, call);
          if (command === 'enableTheming') {
            document.documentElement.dataset.colorMode = answer ? 'dark' : 'light';
          }
          return answer;
        },
      };
    });
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) {
        this.problems.push(`outside request: ${url.origin}`);
        return route.abort();
      }
      if (url.pathname === '/') {
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><html lang="en"><title>Host</title><body style="margin:0"><iframe title="Evidlix" src="/app/index.html" style="border:0;width:100vw;height:100vh;display:block"></iframe>',
        });
      }
      const path = normalize(url.pathname.replace(/^\/app\//, ''));
      const body = await readFile(join(DIST, path)).catch(() => null);
      if (!body) return route.fulfill({ status: 404 });
      return route.fulfill({
        body: path.endsWith('.css')
          ? Buffer.concat([body, await readFile(join(import.meta.dirname, 'dark-theme.css'))])
          : body,
        contentType: TYPES[extname(path)] ?? 'application/octet-stream',
        headers: { 'content-security-policy': POLICY },
      });
    });
    await page.goto(`${ORIGIN}/`);
    return page.frameLocator('iframe');
  }

  adminPage() {
    this.moduleKey = 'evidlix-admin-page';
    this.extension = { type: 'jira:adminPage' };
    this.jira.admin = true;
  }

  use(issues: FakeIssue[]) {
    this.jira.issues = issues;
  }
}

export const test = base.extend<{ host: ForgeHost }>({
  host: async ({ page }, use, testInfo) => {
    const host = new ForgeHost(page);
    await use(host);
    if (testInfo.status !== testInfo.expectedStatus && !page.isClosed()) {
      // Only synthetic fixture pages are used here. Report state without issue content.
      const state = await page
        .frameLocator('iframe')
        .locator('h1,[role="alert"],.progress')
        .allInnerTexts()
        .catch(() => []);
      const actions = host.jira.calls.slice(-6).map((call) => call.path.split('?')[0]);
      throw new Error(
        JSON.stringify({ state, actions, workers: host.workers, problems: host.problems }),
      );
    }
    expect(host.problems).toEqual([]);
  },
});
export { expect };

/** Goes from the first step to the review with fields, comments and files. */
export async function toReview(app: FrameLocator, jql = 'project = DEMO') {
  await app.getByRole('radio', { name: 'JQL query' }).check();
  await app.getByLabel('JQL', { exact: true }).fill(jql);
  await app.getByRole('button', { name: 'Find work items' }).click();
  await app.getByRole('button', { name: 'Add common fields' }).click();
  await app.getByLabel('Comments', { exact: true }).check();
  await app.getByLabel('Attached files', { exact: true }).check();
  await app.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(app.getByRole('heading', { name: 'Review the handover' })).toBeFocused();
}

export async function create(app: FrameLocator, title = 'March handover') {
  await app.getByLabel(/^Title/).fill(title);
  await app.getByLabel(/I have checked this selection/).check();
  await app.getByRole('button', { name: 'Create package' }).click();
}
