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
                 │ invoke (settings and totals only)
        Forge function: src/ ──▶ Forge storage (per installation)
```

There is no external server, no remote, and no egress. The manifest asks for two scopes: `read:jira-work` and `storage:app`. `npm run manifest:check` fails if that changes.

## Export run

1. **Preview.** Resolve the filter, query or keys to a bounded list. Requested keys that Jira does not return are reported, not dropped.
2. **Review.** The user excludes items and files and confirms. The run may only contain files that were shown here.
3. **Start.** The backend checks site rules and the plan, and returns the limits. The browser cannot grant itself more.
4. **Collect.** Read items in batches of 100, then comments, then files. Each file's size is compared with Jira's.
5. **Verify.** Ask Jira again for every collected item. Lost access removes the item. Changed items are read again, up to three times.
6. **Package.** Write the files, `manifest.json` and `SHA256SUMS`. Packages over 250 MB are split into ZIP files that extract into one folder.
7. **Download.** After 30 minutes the download is withdrawn until access is checked again.

State is kept per item, so a stopped or failed run continues where it was within the same tab. Closing the tab ends it.

| State       | Meaning                                                                                              |
| ----------- | ---------------------------------------------------------------------------------------------------- |
| `COMPLETE`  | Everything approved is included. Deliberate exclusions are listed.                                   |
| `PARTIAL`   | Something selected is missing: a failure, a limit, lost access, an uncertain restriction, or a stop. |
| `FAILED`    | No work item could be included. There is no package.                                                 |
| `CANCELLED` | The user stopped without creating a package.                                                         |

## Restriction rules

Anything uncertain is treated as restricted.

- A comment is left out if it has `visibility`, or if `jsdPublic` is not `true`.
- A file is left out if a restricted comment refers to it. If comments cannot be read, or a restricted comment embeds media that cannot be identified, every file that might be affected is left out.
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

| Fact                                                                           | Consequence                                                               |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| `requestJira` runs as the current user                                         | Jira enforces permissions; there is no privileged path                    |
| Files cross the Forge bridge as base64, and requests cannot be aborted         | Three downloads at a time, size checks, 50 MB per file. Needs a live test |
| `POST /issue/bulkfetch` silently omits items the user cannot see               | Every requested item is accounted for by comparison                       |
| `POST /search/jql` uses page tokens and returns IDs in pages of up to 5,000    | Search stops at the limit and says so                                     |
| Jira sends `429` with `Retry-After`                                            | Short waits are automatic; long waits pause the run                       |
| The default content policy allows only same-origin scripts, styles and workers | No inline code, no styling library that injects styles                    |
| Forge storage isolates installations and supports expiry                       | No tenant ID is trusted from the browser; records expire on their own     |
| `context.license` is present only for paid apps in production                  | A missing licence means the preview limits in production                  |

## Decisions

- **Native controls with Atlassian design tokens** instead of Atlaskit, which would need `unsafe-inline` styles.
- **An own ZIP writer** (stored, not compressed) so files are referenced and not copied in memory. Tests open its output with Python and fflate.
- **JQL is not written to the package**, because it can reveal internal names.
