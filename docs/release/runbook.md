# Release runbook

## One-time setup

These need the company's Atlassian and GitHub administrators.

1. Create an Atlassian account with a company email address and two-step verification. In the developer console, create a Developer Space for the company and add a second admin. The first admin also becomes its billing admin. Get approval before adding a payment method.
2. Create an API token **with scopes** for the app **Forge** at `id.atlassian.com/manage-profile/security/api-tokens`. Install the CLI with `npm install -g @forge/cli@16.2.0` and run `forge login`.
3. In a copy of this repository run `forge register evidlix` once and choose the company's Developer Space. Do not use `--personal`. Store the UUID it writes to `manifest.yml` somewhere safe, then run `git restore manifest.yml`. Do not commit the ID. Registering again creates a different app.
4. In GitHub, create the environments `staging` and `production`. Each needs the secrets `FORGE_EMAIL` and `FORGE_API_TOKEN` and the variable `EVIDLIX_APP_ID`. Staging also needs `FORGE_SITE`, a test site without real data. Add required reviewers to `production` and limit it to `main`.
5. Protect `main`: pull request, CI passing, no force push. Protect `staging` against force push. Turn on secret scanning with push protection, Dependabot alerts and private vulnerability reporting. Keep the default setting that workflows from forks need approval and get no secrets.

## Release to staging

GitHub offers the **Deploy** workflow only once it is on `main`. Until the first release, deploy from a computer:

1. Push to `staging` and wait for CI. Check out that commit with no local changes.
2. Set `EVIDLIX_APP_ID`, then run `npm ci`, `npm run build`, `forge lint` and `forge deploy --environment staging`.
3. The first time, install it on a demo site, which Atlassian provides with sample data: `forge install --demo-site --environment staging --product jira --license trial`. Afterwards, upgrade with `forge install --upgrade`.
4. Work through [acceptance](acceptance.md) and record the result there.

After the first release, run **Deploy** from `staging` with environment `staging` instead of step 2.

### Smoke test

After every deployment, in this order. It takes about five minutes.

1. Open Evidlix. The page loads, and the plan shown under **Plan and data** is right.
2. Export three work items with a comment and a file. The result is complete.
3. Download, then run `npm run verify:package -- <file> --manifest <checksum>`. It says intact.
4. Open **History**. The package is listed as current and downloaded once.
5. In the developer console, look at the logs. There are `run` events and no errors.

If a step fails, roll back.

## Release to production

Only with written approval from the release owner, after acceptance has passed.

1. Update `package.json` and `src/shared/version.ts` and write release notes.
2. Merge `staging` into `main` through a reviewed pull request.
3. Run **Deploy** from `main` with environment `production`. It tests again, and refuses a build that differs from the tested one. A reviewer must approve it.
4. Install from the listing on a test site. Make one small handover and verify it.
5. Tag the commit and record it in [evidence](evidence.md).

Adding a scope, or outside access, creates a new major version that every customer's administrator must approve. Avoid it.

## Roll back

Forge has no one-step downgrade, so a rollback is a deployment of older code.

1. Revert the faulty commit on `staging`, test, and release it as above. In an emergency, run **Deploy** from a `main` that contains only the revert.
2. Stored records carry a schema version. Do not release a version that older code cannot read without a migration plan.
3. If people are at risk of leaking content, stop all exports and downloads first: run `forge variables set EVIDLIX_PAUSE_EXPORTS true --environment production`, then deploy the current version again. Variables take effect only with a deployment. Users see a clear message; history, presets and deletion stay available. To undo it, unset the variable and deploy again.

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

| Signal                                    | Where                                                   | Act when                                                       |
| ----------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------- |
| Results                                   | Log events `run`, field `state`                         | More than 5% `FAILED`, or a sudden rise of `PARTIAL`           |
| Time to finish                            | `run`, `msSinceStart` where `attempt` is 1              | The 95th percentile doubles                                    |
| Throttling and outages                    | `run`, `throttled`, `retries`, `outages`                | Rising on several sites: check Atlassian's status page         |
| Plan decisions                            | `run`, `plan`; `error` with code `ENTITLEMENT_REQUIRED` | Paying customers report refusals                               |
| Errors                                    | `error`, fields `code` and `kind`                       | `PROVIDER_UNAVAILABLE` with a `kind` other than `EvidlixError` |
| Cost                                      | Forge usage in the developer console; set a usage alert | Half of the free allowance is used                             |
| One customer's use, retention and trouble | The administrator page in the app, on that site         | A support case needs it                                        |

The cost stays low by design: a normal export needs only a handful of function calls, and content never passes through Forge functions or storage.

Logs hold an event, an action, a code, totals and a reference. Search for the reference a customer gives you. Failures in the browser, such as a failed download, appear only to the user.
