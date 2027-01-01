# Requirements

Scope for version 1. "Core" is built and tested against synthetic data. Live checks are in [acceptance](release/acceptance.md).

| ID    | Requirement                                                                                               | Scope | Evidence                                                                     |
| ----- | --------------------------------------------------------------------------------------------------------- | ----- | ---------------------------------------------------------------------------- |
| FR-01 | Saved filter, JQL or keys; bounded preview with counts                                                    | Core  | `preview.ts`, `ScopeStep.tsx`; search paging, moved and missing keys, limits |
| FR-02 | Nothing selected by default; exact fields; restricted content needs a site rule and an approval           | Core  | `restrictions.ts`, `service.ts`; leak tests over the whole package           |
| FR-03 | All visible items, comments and real files; safe names and HTML; each file once; links handled separately | Core  | `exportRun.ts`, `escape.ts`, `adf.ts`; XSS, traversal, duplicate names       |
| FR-04 | HTML index, CSV, page per item, files, manifest with checksums and omissions; local download only         | Core  | `package.ts`, `zip.ts`; independent checksum and archive checks              |
| FR-05 | Batches, stop, continue and retry within one browser session                                              | Core  | `exportRun.ts`, `useExport.ts`                                               |
| FR-06 | Presets, history, licence state and help; no work item content stored                                     | Core  | `service.ts`; storage is inspected after an export                           |

**Deferred:** worklogs, linked work items, remote links, change history, PDF output, editing a preset in place (delete and save again), resuming on another device.

**Excluded:** backup and restore, remote storage, cloud sharing, email, deleting or changing Jira data, privileged access, AI.

The product owner still has to approve this classification.

## Limits

|                         | Subscription, trial or development | No subscription |
| ----------------------- | ---------------------------------: | --------------: |
| Work items per handover |                              2,000 |              10 |
| Files per handover      |                              5,000 |              10 |
| Largest file            |                              50 MB |            5 MB |
| Total files             |                               1 GB |           25 MB |

Administrators can lower the work item and file size limits. The file and total limits are design values until tested on a live site.
