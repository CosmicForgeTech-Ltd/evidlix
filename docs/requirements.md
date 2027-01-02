# Requirements

Every requirement of the implementation plan for version 1, with where it is built and what proves it.

**Status.** `Verified`: built and covered by automated tests against a synthetic Jira. `External`: prepared, but needs a Forge deployment, a live site or a company account. `Owner`: needs a decision or approval. Live checks are numbered as in [acceptance](release/acceptance.md).

Tests: **U** `tests/unit/`, **E** `tests/e2e/`.

## Functions

| ID   | Requirement                                                              | Built in                                        | Evidence                                                          | Status   |
| ---- | ------------------------------------------------------------------------ | ----------------------------------------------- | ----------------------------------------------------------------- | -------- |
| F-01 | Choose by saved filter, JQL or keys                                      | `ScopeStep.tsx`, `domain/keys.ts`, `preview.ts` | U adapters; E first run, navigator                                | Verified |
| F-02 | Bounded preview with counts                                              | `jobs/preview.ts`                               | U selection and bounds                                            | Verified |
| F-03 | Nothing is selected or approved by default; exact fields                 | `ContentStep.tsx`, `ReviewStep.tsx`             | E first run, mistakes next to the input                           | Verified |
| F-04 | Restricted and internal comments stay out without a rule and an approval | `domain/restrictions.ts`, `service.ts`          | U restricted content, files of restricted comments; E restricted  | Verified |
| F-05 | All visible items and comments, page by page                             | `adapter/jira.ts`                               | U paging, 2,000 items, comments                                   | Verified |
| F-06 | Real files, each once, compared with their size                          | `jobs/exportRun.ts`                             | U files; E 1, 10, 25 and 50 MB                                    | Verified |
| F-07 | Safe file names and HTML; links handled separately                       | `export/escape.ts`, `adf.ts`, `documents.ts`    | U safety                                                          | Verified |
| F-08 | Index, CSV, page per item, files, manifest with checksums and omissions  | `export/package.ts`                             | U golden package, checksums recomputed by other tools; E download | Verified |
| F-09 | Local download only                                                      | `useExport.ts`, `manifest.yml`                  | `manifest:check`; E content policy                                | Verified |
| F-10 | Batches, stop, continue, retry within one browser session                | `exportRun.ts`, `useExport.ts`                  | U failures; E stop, continue, retry, sign-out                     | Verified |
| F-11 | Presets without work item content or approvals                           | `service.ts`, `Library.tsx`                     | U service; E presets                                              | Verified |
| F-12 | History, plan and help                                                   | `Library.tsx`, `Settings.tsx`, `Help.tsx`       | U runs; E history                                                 | Verified |
| F-13 | Start from the issue navigator or a global page                          | `manifest.yml`, `App.tsx`                       | E navigator; live 7                                               | Verified |
| F-14 | Reviewers can read authorised records, and nothing else                  | `service.ts` (`shareRun`, `getSharedRun`)       | U review records; E shares a record                               | Verified |

## Correctness and lifecycle

| ID   | Requirement                                                                | Built in                         | Evidence                                                             | Status   |
| ---- | -------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------- | -------- |
| C-01 | Complete only if everything approved was delivered, judged after packaging | `domain/ledger.ts`, `package.ts` | U content that cannot be reproduced, ledger                          | Verified |
| C-02 | Each item is complete, omitted or failed, with a reason                    | `domain/ledger.ts`               | U ledger                                                             | Verified |
| C-03 | Screen, history, CSV, HTML, manifest and ZIP agree                         | `package.ts`                     | U content that cannot be reproduced; E download                      | Verified |
| C-04 | The finished archive is checked before it is offered                       | `export/verify.ts`               | U the finished archive                                               | Verified |
| C-05 | Stable order: key, time, comment ID                                        | `exportRun.ts`, `documents.ts`   | U golden package                                                     | Verified |
| C-06 | Defined states and transitions                                             | `src/jobs/runs.ts`               | U runs                                                               | Verified |
| C-07 | Idempotent requests; concurrent tabs and retries are safe                  | `service.ts` (`changeRun`)       | U runs; live 9c                                                      | Verified |
| C-08 | Results are checked for limits and contradictions                          | `privacy/validate.ts`, `runs.ts` | U 22 refused results, limits                                         | Verified |
| C-09 | Revisions of a package stay on record                                      | `runs.ts`                        | U keep every package; E discards a finished package                  | Verified |
| C-10 | A stopped export is marked as partial                                      | `useExport.ts`                   | U, E stop                                                            | Verified |
| C-11 | Retries follow `Retry-After`, are bounded, and never repeat refusals       | `adapter/jira.ts`                | U Jira client                                                        | Verified |
| C-12 | Repeated, missing, changing or malformed pages are noticed                 | `adapter/jira.ts`                | U Jira client                                                        | Verified |
| C-13 | 500 and 2,000 items; 0, 1 and 100 files; duplicate names                   | `exportRun.ts`                   | U selection and bounds; E volume                                     | Verified |
| C-14 | 50 MB per file and 1 GB in total                                           | `limits.ts`, `package.ts`        | E volume, [measured](release/evidence.md#measured-limits); live 1, 2 | External |

## Access, plan and security

| ID   | Requirement                                                                       | Built in                                   | Evidence                                                              | Status   |
| ---- | --------------------------------------------------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------- | -------- |
| S-01 | Jira enforces access; every read runs as the user                                 | `adapter/bridge.ts`                        | U isolation by user; live 9                                           | Verified |
| S-02 | Access is checked again before every download, and failure stops it               | `exportRun.ts` (`confirm`), `useExport.ts` | U access that changes; E discards, checks plan and rules, every part  | Verified |
| S-03 | Permission changes that do not touch the time of update are noticed               | `exportRun.ts` (`verifyComments`)          | U 10 changes, each during and after the export                        | Verified |
| S-04 | Uncertain restrictions count as restricted                                        | `domain/restrictions.ts`                   | U which files a restricted comment brings                             | Verified |
| S-05 | Withheld content appears nowhere: ZIP, CSV, HTML, manifest, storage, logs         | `package.ts`, `service.ts`                 | U leak searches; E storage is inspected                               | Verified |
| S-06 | The plan comes from Atlassian and is checked at every step                        | `billing/entitlement.ts`, `service.ts`     | U follow the subscription; E preview limits; live 14                  | Verified |
| S-07 | Every limit is enforced for the stored result; the client-side rest is documented | `runs.ts`                                  | U hold every limit; [known limits](data-and-security.md#known-limits) | Verified |
| S-08 | Lapsed customers keep access to history and deletion                              | `service.ts`                               | U follow the subscription                                             | Verified |
| S-09 | Administrator rules apply at start, continue, result and download                 | `runs.ts` (`assertAllowed`)                | U every other step refuses; E checks rules                            | Verified |
| S-10 | Users and sites cannot reach each other's data                                    | `privacy/identity.ts`                      | U isolation                                                           | Verified |
| S-11 | Direct calls are validated and refused without identity                           | `validate.ts`, `service.ts`                | U isolation, input validation                                         | Verified |
| S-12 | HTML, CSV, ZIP path, link and file name attacks                                   | `escape.ts`, `zip.ts`, `adf.ts`            | U safety                                                              | Verified |
| S-13 | Least permission, no egress, strict content policy                                | `manifest.yml`                             | `manifest:check`; E content policy; live 5, 8                         | Verified |
| S-14 | No secrets or customer data in the repository                                     | `scripts/`, CI                             | `secrets:check`                                                       | Verified |

## Privacy and lifecycle

| ID   | Requirement                                         | Built in                         | Evidence                                 | Status   |
| ---- | --------------------------------------------------- | -------------------------------- | ---------------------------------------- | -------- |
| P-01 | No work item content is stored                      | `service.ts`                     | E storage is inspected                   | Verified |
| P-02 | Records expire; retention can be set                | `limits.ts`, `store.ts`          | U administration                         | Verified |
| P-03 | Deletion is complete and wins over running exports  | `service.ts` (`setUnlessErased`) | U deleting data; E ends a running export | Verified |
| P-04 | Logs without personal data or content               | `service.ts`                     | U logs                                   | Verified |
| P-05 | Install, upgrade, uninstall, reinstall              | `manifest.yml`                   | Live 8, 12, 13                           | External |
| P-06 | Privacy notice, terms and data processing agreement | `docs/legal/`                    | Drafts; need counsel                     | External |

## Interface

| ID   | Requirement                                                               | Built in            | Evidence                                      | Status   |
| ---- | ------------------------------------------------------------------------- | ------------------- | --------------------------------------------- | -------- |
| U-01 | First-time explanation, empty, loading, error, partial and success states | `ui/`               | E all journeys                                | Verified |
| U-02 | Keyboard, focus, status messages, contrast, light and dark, 360 px        | `ui/`, `styles.css` | E axe (WCAG 2.2 AA), keyboard, narrow screens | Verified |
| U-03 | Screen readers in practice                                                | `ui/`               | Live 18                                       | External |
| U-04 | Preview within 5 seconds without throttling                               | `preview.ts`        | Live 16                                       | External |
| U-05 | Three pilot users succeed without help                                    | `Help.tsx`, guides  | Live 19                                       | External |

## Delivery and operation

| ID   | Requirement                                                               | Built in                                               | Evidence                         | Status   |
| ---- | ------------------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------- | -------- |
| D-01 | Reproducible build, pinned tools, full checks in CI                       | `.github/workflows/ci.yml`                             | CI on every push                 | Verified |
| D-02 | Separate staging and production deployment from tested builds             | `.github/workflows/deploy.yml`                         | Needs accounts; live 8           | External |
| D-03 | Logs, usage totals, thresholds, cost control                              | `service.ts`, [runbook](release/runbook.md#operations) | U usage report                   | Verified |
| D-04 | Emergency stop and rollback                                               | `service.ts`, runbook                                  | U stopped for everybody; live 20 | External |
| D-05 | User, administrator, security, release and listing documents              | `docs/`                                                | This folder                      | Verified |
| D-06 | Full subscription cycle                                                   | Atlassian                                              | Live 15                          | External |
| D-07 | Market validation, price, name and trademark, partner and payout accounts | Company                                                | Kept outside this repository     | Owner    |
| D-08 | Listing approved and published                                            | [Draft](release/listing.md)                            | Atlassian's approval             | External |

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
