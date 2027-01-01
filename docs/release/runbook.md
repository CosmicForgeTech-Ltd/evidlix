# Release runbook

## One-time setup

These need the company's Atlassian and GitHub administrators.

1. Create the Atlassian developer account with a company email address and two-step verification. Name a second person with recovery access.
2. In a copy of this repository run `npx @forge/cli@16.2.0 login`, then `forge register evidlix`. Put the ID it writes into the GitHub variable `EVIDLIX_APP_ID` and restore `manifest.yml`. Do not commit the ID.
3. In GitHub, create the environments `staging` and `production`. Each needs the secrets `FORGE_EMAIL` and `FORGE_API_TOKEN` and the variable `EVIDLIX_APP_ID`. Staging also needs `FORGE_SITE`, a test site without real data. Add required reviewers to `production` and limit it to `main`.
4. Protect `main`: pull request, CI passing, no force push. Protect `staging` against force push. Turn on secret scanning and private vulnerability reporting.

## Release to staging

1. Push to `staging` and wait for CI.
2. Run the **Deploy** workflow from `staging` with environment `staging`.
3. The first time, install it: `forge install --environment staging --site <site> --product jira --license trial`
4. Work through [acceptance](acceptance.md) and record the result there.

## Release to production

Only with written approval from the release owner, after acceptance has passed.

1. Update `package.json` and `src/shared/version.ts` and write release notes.
2. Merge `staging` into `main` through a reviewed pull request.
3. Run **Deploy** from `main` with environment `production`. A reviewer must approve it.
4. Install from the listing on a test site. Make one small handover and verify it.
5. Tag the commit and record it in [evidence](evidence.md).

Adding a scope, or outside access, creates a new major version that every customer's administrator must approve. Avoid it.

## Roll back

Forge has no one-step downgrade, so a rollback is a deployment of older code.

1. Revert the faulty commit on `staging`, test, and release it as above. In an emergency, run **Deploy** from a `main` that contains only the revert.
2. Stored records carry a schema version. Do not release a version that older code cannot read without a migration plan.
3. If people are at risk of leaking content, and a fix will take time, release a version whose `startRun` refuses every run with a clear message. Presets and deletion stay available.

Practise this on staging before the first production release.

## Incidents

1. Tell the owner. Stop the affected function as above.
2. Keep only the evidence needed: times, versions, references. Never ask customers for packages.
3. If customer data may be affected, follow Atlassian's security incident process for Marketplace partners and take legal advice on notification.
4. Release the fix, tell affected customers, and write down the cause and the test that now covers it.

## Operations

There is no CosmicForge server to monitor. Use the Forge developer console.

| When               | Check                                                                     |
| ------------------ | ------------------------------------------------------------------------- |
| Daily, or by alert | Invocation errors and error codes. Create alerts in the developer console |
| Weekly             | Support requests, Forge usage against the free allowance                  |
| Monthly            | Atlassian changelog, Marketplace policies, `npm outdated`, `npm audit`    |
| Quarterly          | Limits, retention, access to accounts and secrets                         |

Logs hold an event, an action, a code and a reference. Search for the reference a customer gives you. Failures in the browser, such as a failed download, appear only to the user.
