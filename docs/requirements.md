# Requirements

Every requirement of the implementation plan for version 1, with where it is built and what proves it.

**Status.** `Verified`: built and covered by automated tests against a synthetic Jira. `External`: prepared, but needs a Forge deployment, a live site or a company account. `Owner`: needs a decision or approval. Live checks are numbered as in [acceptance](release/acceptance.md).

Tests: **U** `tests/unit/`, **E** `tests/e2e/`.

The last column maps each row to outstanding [live acceptance](release/acceptance.md) checks or a named release task. [Staging evidence](release/evidence.md) applies to the deployment as a whole. A successful deployment proves packaging and installation only. No live feature is certified by CI. See the [commercial checklist](release/launch.md) for company tasks.

## Functions

| ID   | Requirement                                                              | Built in                                        | Evidence                                                          | Status   | Outstanding |
| ---- | ------------------------------------------------------------------------ | ----------------------------------------------- | ----------------------------------------------------------------- | -------- | ----------- |
| F-01 | Choose by saved filter, JQL or keys                                      | `ScopeStep.tsx`, `domain/keys.ts`, `preview.ts` | U adapters; E first run, navigator                                | Verified | 7, 16       |
| F-02 | Bounded preview with counts                                              | `jobs/preview.ts`                               | U selection and bounds                                            | Verified | 16, 17      |
| F-03 | Nothing is selected or approved by default; exact fields                 | `ContentStep.tsx`, `ReviewStep.tsx`             | E first run, mistakes next to the input                           | Verified | 5, 7        |
| F-04 | Restricted and internal comments stay out without a rule and an approval | `domain/restrictions.ts`, `service.ts`          | U restricted content, files of restricted comments; E restricted  | Verified | 3, 4, 9     |
| F-05 | All visible items and comments, page by page                             | `adapter/jira.ts`                               | U paging, 2,000 items, comments                                   | Verified | 9, 17       |
| F-06 | Real files, each once, compared with their size                          | `jobs/exportRun.ts`                             | U files; E 1, 10, 25 and 50 MB                                    | Verified | 1, 2        |
| F-07 | Safe file names and HTML; links handled separately                       | `export/escape.ts`, `adf.ts`, `documents.ts`    | U safety                                                          | Verified | 1, 4        |
| F-08 | Index, CSV, page per item, files, manifest with checksums and omissions  | `export/package.ts`                             | U golden package, checksums recomputed by other tools; E download | Verified | 1, 2, smoke |
| F-09 | Local download only                                                      | `useExport.ts`, `manifest.yml`                  | `manifest:check`; E content policy                                | Verified | 5, 8        |
| F-10 | Batches, stop, continue, retry within one browser session                | `exportRun.ts`, `useExport.ts`                  | U failures; E stop, continue, retry, sign-out                     | Verified | 10, 17      |
| F-11 | Presets without work item content or approvals                           | `service.ts`, `Library.tsx`                     | U service; E presets                                              | Verified | 9, 12       |
| F-12 | History, plan and help                                                   | `Library.tsx`, `Settings.tsx`, `Help.tsx`       | U runs; E history                                                 | Verified | 5, 14       |
| F-13 | Start from the issue navigator or a global page                          | `manifest.yml`, `App.tsx`                       | E navigator; live 7                                               | Verified | 7           |
| F-14 | Reviewers can read authorised records, and nothing else                  | `service.ts` (`shareRun`, `getSharedRun`)       | U review records; E shares a record                               | Verified | 9c, 12      |

## Correctness and lifecycle

| ID   | Requirement                                                                | Built in                         | Evidence                                                             | Status   | Outstanding |
| ---- | -------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------- | -------- | ----------- |
| C-01 | Complete only if everything approved was delivered, judged after packaging | `domain/ledger.ts`, `package.ts` | U content that cannot be reproduced, ledger                          | Verified | 1, 4, 10    |
| C-02 | Each item is complete, omitted or failed, with a reason                    | `domain/ledger.ts`               | U ledger                                                             | Verified | 9a, 10      |
| C-03 | Screen, history, CSV, HTML, manifest and ZIP agree                         | `package.ts`                     | U content that cannot be reproduced; E download                      | Verified | smoke, 17   |
| C-04 | The finished archive is checked before it is offered                       | `export/verify.ts`               | U the finished archive                                               | Verified | 1, smoke    |
| C-05 | Stable order: key, time, comment ID                                        | `exportRun.ts`, `documents.ts`   | U golden package                                                     | Verified | 17          |
| C-06 | Defined states and transitions                                             | `src/jobs/runs.ts`               | U runs                                                               | Verified | 9c, 10      |
| C-07 | Idempotent requests; concurrent tabs and retries are safe                  | `service.ts` (`changeRun`)       | U runs; live 9c                                                      | Verified | 9c          |
| C-08 | Results are checked for limits and contradictions                          | `privacy/validate.ts`, `runs.ts` | U 22 refused results, limits                                         | Verified | 14, 17      |
| C-09 | Revisions of a package stay on record                                      | `runs.ts`                        | U keep every package; E discards a finished package                  | Verified | 9a, 9c      |
| C-10 | A stopped export is marked as partial                                      | `useExport.ts`                   | U, E stop                                                            | Verified | 10          |
| C-11 | Retries follow `Retry-After`, are bounded, and never repeat refusals       | `adapter/jira.ts`                | U Jira client                                                        | Verified | 17a         |
| C-12 | Repeated, missing, changing or malformed pages are noticed                 | `adapter/jira.ts`                | U Jira client                                                        | Verified | 17          |
| C-13 | 500 and 2,000 items; 0, 1 and 100 files; duplicate names                   | `exportRun.ts`                   | U selection and bounds; E volume                                     | Verified | 1, 17       |
| C-14 | 50 MB per file and 1 GB in total                                           | `limits.ts`, `package.ts`        | E volume, [measured](release/evidence.md#measured-limits); live 1, 2 | External | 1, 2        |

## Access, plan and security

| ID   | Requirement                                                                       | Built in                                   | Evidence                                                              | Status   | Outstanding            |
| ---- | --------------------------------------------------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------- | -------- | ---------------------- |
| S-01 | Jira enforces access; every read runs as the user                                 | `adapter/bridge.ts`                        | U isolation by user; live 9                                           | Verified | 9, 12                  |
| S-02 | Access is checked again before every download, and failure stops it               | `exportRun.ts` (`confirm`), `useExport.ts` | U access that changes; E discards, checks plan and rules, every part  | Verified | 9a, 9b                 |
| S-03 | Permission changes that do not touch the time of update are noticed               | `exportRun.ts` (`verifyComments`)          | U 10 changes, each during and after the export                        | Verified | 4, 9a                  |
| S-04 | Uncertain restrictions count as restricted                                        | `domain/restrictions.ts`                   | U which files a restricted comment brings                             | Verified | 3, 4                   |
| S-05 | Withheld content appears nowhere: ZIP, CSV, HTML, manifest, storage, logs         | `package.ts`, `service.ts`                 | U leak searches; E storage is inspected                               | Verified | 4, 9, log inspection   |
| S-06 | The plan comes from Atlassian and is checked at every step                        | `billing/entitlement.ts`, `service.ts`     | U follow the subscription; E preview limits; live 14                  | Verified | 14, 15                 |
| S-07 | Every limit is enforced for the stored result; the client-side rest is documented | `runs.ts`                                  | U hold every limit; [known limits](data-and-security.md#known-limits) | Verified | 14, client trust limit |
| S-08 | Lapsed customers keep access to history and deletion                              | `service.ts`                               | U follow the subscription                                             | Verified | 14                     |
| S-09 | Administrator rules apply at start, continue, result and download                 | `runs.ts` (`assertAllowed`)                | U every other step refuses; E checks rules                            | Verified | 9b, 11                 |
| S-10 | Users and sites cannot reach each other's data                                    | `privacy/identity.ts`                      | U isolation                                                           | Verified | 9, 12                  |
| S-11 | Direct calls are validated and refused without identity                           | `validate.ts`, `service.ts`                | U isolation, input validation                                         | Verified | 11                     |
| S-12 | HTML, CSV, ZIP path, link and file name attacks                                   | `escape.ts`, `zip.ts`, `adf.ts`            | U safety                                                              | Verified | 4, package inspection  |
| S-13 | Least permission, no egress, strict content policy                                | `manifest.yml`                             | `manifest:check`; E content policy; live 5, 8                         | Verified | 5, 8                   |
| S-14 | No secrets or customer data in the repository                                     | `scripts/`, CI                             | `secrets:check`                                                       | Verified | push protection        |

## Privacy and lifecycle

| ID   | Requirement                                         | Built in                         | Evidence                                 | Status   | Outstanding             |
| ---- | --------------------------------------------------- | -------------------------------- | ---------------------------------------- | -------- | ----------------------- |
| P-01 | No work item content is stored                      | `service.ts`                     | E storage is inspected                   | Verified | 12a, storage inspection |
| P-02 | Records expire; retention can be set                | `limits.ts`, `store.ts`          | U administration                         | Verified | 12a, expiry observation |
| P-03 | Deletion is complete and wins over running exports  | `service.ts` (`setUnlessErased`) | U deleting data; E ends a running export | Verified | 12a                     |
| P-04 | Logs without personal data or content               | `service.ts`                     | U logs                                   | Verified | smoke, log inspection   |
| P-05 | Install, upgrade, uninstall, reinstall              | `manifest.yml`                   | Live 8, 12, 13                           | External | 8, 12, 13               |
| P-06 | Privacy notice, terms and data processing agreement | `docs/legal/`                    | Drafts; need counsel                     | External | counsel approval        |

## Interface

| ID   | Requirement                                                               | Built in            | Evidence                                      | Status   | Outstanding |
| ---- | ------------------------------------------------------------------------- | ------------------- | --------------------------------------------- | -------- | ----------- |
| U-01 | First-time explanation, empty, loading, error, partial and success states | `ui/`               | E all journeys                                | Verified | 5, 10, 19   |
| U-02 | Keyboard, focus, status messages, contrast, light and dark, 360 px        | `ui/`, `styles.css` | E axe (WCAG 2.2 AA), keyboard, narrow screens | Verified | 5, 6, 18    |
| U-03 | Screen readers in practice                                                | `ui/`               | Live 18                                       | External | 18          |
| U-04 | Preview within 5 seconds without throttling                               | `preview.ts`        | Live 16                                       | External | 16          |
| U-05 | Three pilot users succeed without help                                    | `Help.tsx`, guides  | Live 19                                       | External | 19          |

## Delivery and operation

| ID   | Requirement                                                               | Built in                                               | Evidence                         | Status   | Outstanding            |
| ---- | ------------------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------- | -------- | ---------------------- |
| D-01 | Reproducible build, pinned tools, full checks in CI                       | `.github/workflows/ci.yml`                             | CI on every push                 | Verified | CI on candidate        |
| D-02 | Separate staging and production deployment from tested builds             | `.github/workflows/deploy.yml`                         | Needs accounts; live 8           | External | 8, production approval |
| D-03 | Logs, usage totals, thresholds, cost control                              | `service.ts`, [runbook](release/runbook.md#operations) | U usage report                   | Verified | alerts and cost drill  |
| D-04 | Emergency stop and rollback                                               | `service.ts`, runbook                                  | U stopped for everybody; live 20 | External | 20                     |
| D-05 | User, administrator, security, release and listing documents              | `docs/`                                                | This folder                      | Verified | publish approved URLs  |
| D-06 | Full subscription cycle                                                   | Atlassian                                              | Live 15                          | External | 15                     |
| D-07 | Market validation, price, name and trademark, partner and payout accounts | Company                                                | Kept outside this repository     | Owner    | company checklist      |
| D-08 | Listing approved and published                                            | [Draft](release/listing.md)                            | Atlassian's approval             | External | partner submission     |

## Left out of version 1

The product owner has to approve this list (**Owner**).

- **Later:** worklogs, linked work items, remote links, change history, PDF output, editing a preset in place (delete and save again), resuming on another device.
- **Never planned:** backup and restore, remote storage, cloud sharing, email, deleting or changing Jira data, privileged access, AI.

## Limits

|                         | Subscription, trial or development | No subscription |
| ----------------------- | ---------------------------------: | --------------: |
| Work items per handover |                              2,000 |              10 |
| Files per handover      |                              5,000 |              10 |
| Largest file            |                              50 MB |            5 MB |
| Total files             |                               1 GB |           25 MB |
| ZIP files               |                       20 of 250 MB |      3 of 25 MB |

Administrators can lower the work item and file size limits. The file and total limits were measured in a browser against a synthetic Jira, and stay provisional until tested on a live site.
