# Architecture

```text
Browser (Forge Custom UI, sandboxed frame)            Atlassian
┌──────────────────────────────────────────┐
│ ui/      screens                         │
│ jobs/    preview, export run, retries    │──requestJira──▶ Jira REST API v3
│ domain/  selection and restriction rules │   as the user
│ adapter/ Jira calls, error mapping       │
│ export/  HTML, CSV, checksums, ZIP       │──▶ download
│ worker   SHA-256 and CRC-32              │
└────────────────┬─────────────────────────┘
                 │ invoke (settings, totals, checksums)
        Forge function: src/ ──▶ Forge storage (per installation)
```

There is no external server, no remote, and no egress. The manifest asks for two scopes: `read:jira-work` and `storage:app`. `npm run manifest:check` fails if that changes.

## Export run

1. **Preview.** Resolve the filter, query or keys to a bounded list. Requested keys that Jira does not return are reported, not dropped.
2. **Review.** The user excludes items and files and confirms. The run may only contain files that were shown here.
3. **Start.** The backend checks site rules and the plan, and returns the limits. The browser cannot grant itself more.
4. **Collect.** Read items in batches of 100, then comments, then files. Each file's size is compared with Jira's.
5. **Verify.** Ask Jira again for every item, comment and file list that was read. Lost access removes the content. Changed items are read again, up to three times. Comments are compared one by one, because restricting a comment need not change the item's time of update.
6. **Package.** Render every document first, then decide the result, then write the files, `manifest.json` and `SHA256SUMS`. Packages over 250 MB, documents and ZIP overhead included, are split into ZIP files that extract into one folder. The finished ZIP files are read back and every file in them is hashed again. A package that fails this check is never offered.
7. **Register.** The backend checks the totals against the request, the plan and the site rules, and stores them with the manifest checksum as a new revision.
8. **Download.** Every download of every part, and of the internal report, first repeats step 5, asks Jira for each file's details, and asks the backend to authorise this exact package. If anything changed, the package is withdrawn and can be rebuilt. If a check cannot be completed, nothing is downloaded. A package can be downloaded for 24 hours.

State is kept per item, so a stopped or failed run continues where it was within the same tab. Closing the tab ends it.

| State         | Meaning                                                                                                                           | Next                     |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| `RUNNING`     | Collecting or packaging. There is no queue: work starts at once in the browser                                                    | any except `INVALIDATED` |
| `PAUSED`      | Waiting for the user after a stop, sign-out, long throttling or an error                                                          | `RUNNING`, `CANCELLED`   |
| `COMPLETE`    | Everything approved is included. Deliberate exclusions are listed                                                                 | `RUNNING`, `INVALIDATED` |
| `PARTIAL`     | Something selected is missing: a failure, a limit, lost access, an uncertain restriction, content that cannot be shown, or a stop | `RUNNING`, `INVALIDATED` |
| `FAILED`      | No work item could be included. There is no package                                                                               | `RUNNING`                |
| `INVALIDATED` | The package was withdrawn because access, content, plan or rules changed                                                          | `RUNNING`                |
| `CANCELLED`   | The user gave up without creating a package                                                                                       | none                     |
| `EXPIRED`     | Open, but not heard of for six hours, for example because the browser closed. Worked out when read, not stored                    | none                     |

### Concurrent and repeated calls

- A start request carries an ID chosen by the browser. Repeating it returns the same run.
- Each continue or retry raises the attempt number. Calls from an older attempt, such as another tab, are refused.
- Forge storage has no compare-and-set for plain keys, but it can create a key atomically. Whoever creates the lock for version _n_ of a run may write version _n + 1_. A lock left by a function that died is taken over after 30 seconds.
- Repeating a result does not create a second revision.
- Deleting data first writes a marker with the time. Every later write checks it, so a running export cannot bring deleted data back.

## Restriction rules

Anything uncertain is treated as restricted.

- A comment is left out if it has `visibility`, or if `jsdPublic` is not `true`.
- A reply is treated like the comment it answers, and left out if that comment cannot be seen.
- A file is left out if a restricted comment refers to it: by attachment ID in its links or rendered text, by media ID, or by name. Every file with that name counts, and a name that merely appears in the text is enough.
- If comments cannot be read, or a restricted comment embeds media that cannot be matched to a file, every file that might be affected is left out as uncertain.
- If two comments show the same file, the restricted one decides.
- A work item is left out if it has a security level.
- Including any of these needs the site rule **and** an approval for that handover. Approvals are never saved in presets.

The client's manifest gives the type and reason for what was left out, never its name, key or size. The preparer can download a separate internal report with those details.

## Package format

`evidlix-manifest/1`. Every entry has a `type`, a `status` (`COMPLETE`, `OMITTED`, `FAILED`) and, where it applies, a `reason`, `path`, `bytes` and `sha256`.

```text
<title>/
  index.html  summary.csv  links.csv (if any)  manifest.json  SHA256SUMS
  issues/DEMO-1.html
  attachments/DEMO-1/10001-report.pdf
```

Check a package with `npm run verify:package -- package.zip --manifest <checksum>` or `shasum -a 256 -c SHA256SUMS`.

Checksums show that files did not change. They do not prove who made the package, which is why the manifest checksum is shown for sending separately.

## Platform facts this design depends on

Checked in December 2026 against Atlassian's documentation and the source of the pinned packages. Recheck when upgrading.

| Fact                                                                                             | Consequence                                                               |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| `requestJira` runs as the current user                                                           | Jira enforces permissions; there is no privileged path                    |
| Files cross the Forge bridge as base64, and requests cannot be aborted                           | Three downloads at a time, size checks, 50 MB per file. Needs a live test |
| `POST /issue/bulkfetch` silently omits items the user cannot see                                 | Every requested item is accounted for by comparison                       |
| `POST /search/jql` uses page tokens and returns IDs in pages of up to 5,000                      | Search stops at the limit and says so                                     |
| Jira sends `429` with `Retry-After`                                                              | Short waits are automatic; long waits pause the run                       |
| The default content policy allows only same-origin scripts, styles and workers                   | No inline code, no styling library that injects styles                    |
| Forge storage isolates installations and supports expiry                                         | No tenant ID is trusted from the browser; records expire on their own     |
| `kvs.set` with `keyPolicy: FAIL_IF_EXISTS` is atomic; expired keys can linger for up to 48 hours | Locks and dates are checked by the app, not left to expiry                |
| `POST /comment/list` returns only comments the user can see                                      | Thousands of comments can be checked before a download in a few requests  |
| Rendered comments carry the media ID next to the attachment ID                                   | Embedded files are identified exactly. Seen on a real site                |
| `context.license` is present only for paid apps in production                                    | A missing licence means the preview limits in production                  |

## Decisions

- **Native controls with Atlassian design tokens** instead of Atlaskit, which would need `unsafe-inline` styles.
- **An own ZIP writer** (stored, not compressed) so files are referenced and not copied in memory. Tests open its output with Python and fflate.
- **Sharing for review uses a code**, not a list of people, because naming people would need another permission. The code is random, stored only as a hash, works on one site for 30 days, and opens one record without work items, files or names.
- **No upgrade from schema version 1**: that version was never deployed, so no such records exist.
- **JQL is not written to the package**, because it can reveal internal names.
