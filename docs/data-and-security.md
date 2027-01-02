# Data and security

Basis for the privacy notice and Atlassian's security questionnaire.

## Data inventory

| Data                                                                                                                                    | Where                                              | Kept                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------- |
| Work items, comments, files, packages, internal report                                                                                  | The user's browser memory, then their own download | Until the tab closes                                             |
| Presets: name, filter name or JQL, field IDs, file rules                                                                                | Forge storage for the site                         | 365 days after the last save, or until deleted                   |
| History: title, state, chosen field IDs and file rules, totals, part sizes, checksums, dates, download counts, retry counts, plan state | Forge storage for the site                         | 90 days after the last change by default (administrator setting) |
| Review code: a hash of the code, and which record it opens                                                                              | Forge storage for the site                         | 30 days, or until sharing stops                                  |
| Technical keys: start requests, locks, time of the last deletion                                                                        | Forge storage for the site                         | 1 day                                                            |
| Site rules                                                                                                                              | Forge storage for the site                         | Until deleted or uninstalled                                     |
| Owner of a preset or history entry                                                                                                      | A hash of site ID and account ID                   | With the record                                                  |
| Logs: action, duration, error code, random reference, result totals, retry counts                                                       | Forge logs                                         | Atlassian's log retention                                        |

Titles, preset names and JQL are typed by users and may contain personal or client names. The owner hash is a pseudonym, not anonymous: someone who already knows an account ID and site ID could recompute it.

**Deletion.** Users delete their own data, and administrators all app data, inside the app. Forge removes expired records within 48 hours. Atlassian keeps deleted app data recoverable for up to 21 days, and keeps an uninstalled app's storage for 28 days. CosmicForge cannot shorten these times. Reinstalling does not bring data back by itself. Uninstalling stops all calls to the app, but cannot remove packages that people downloaded.

Not collected: analytics, email addresses, account IDs, work item content, card details. Sub-processor: Atlassian, as the host. Data residency follows Forge storage.

## Threats and controls

| Threat                                                  | Control                                                                                                                                                     |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exporting more than the user may see                    | All Jira reads run as the user; access is checked again before packaging and before every download                                                          |
| Restricted content reaching a client                    | Left out by default; site rule plus approval; uncertain cases are left out; tests search the whole package for leaks                                        |
| Names of hidden items leaking through the omission list | The package gives only type, reason and count                                                                                                               |
| A package outliving a permission, rule or subscription  | Each download needs a fresh answer from Jira and the backend; if either says no, the package is withdrawn; if either is unavailable, nothing is handed over |
| A reviewer seeing more than intended                    | A random 128-bit code opens one record: title, state, totals, checksums. No work items, files, names or rights                                              |
| A browser reporting false results                       | Totals must be consistent, match the request and fit the limits; otherwise nothing is stored                                                                |
| One user or site reading another's settings             | Identity comes from the Forge context, never the request; storage is isolated per installation; negative tests                                              |
| Changing site rules without permission                  | Administrator permission is checked with Jira on every change                                                                                               |
| Avoiding plan limits                                    | The backend decides the plan from Atlassian's licence; the browser receives limits. See below                                                               |
| Scripts in Jira text                                    | Text is escaped; only known formatting is written; links are limited to safe schemes; packages have a policy that blocks scripts                            |
| Formulas in the CSV                                     | Cells that start like a formula are neutralised                                                                                                             |
| Dangerous file names or archive paths                   | Names are rebuilt from safe characters, prefixed with the file ID, and checked again in the ZIP writer                                                      |
| Tampering after delivery                                | SHA-256 per file and a manifest checksum sent separately                                                                                                    |
| Dependency or pipeline compromise                       | Exact versions, lockfile, audit, pinned actions, read-only tokens, separate deploy credentials                                                              |

## Known limits

- The export runs in the browser, and browser code is never tamper-proof. Someone who changes their own copy of the page can skip the limits and the checks before a download. The result is a file made from data that Jira already shows them, and that they could copy by other means. They cannot see more than Jira allows, change site rules, obtain a plan, or get an oversized package into the history. Preventing it would mean sending work item content through a server, which Evidlix avoids on purpose.
- A file that was downloaded cannot be called back.
- Between the last check and the moment the browser saves the file, access can still change. The gap is normally below a second.
- A restricted comment that the preparer cannot see cannot be taken into account. Evidlix relies on Jira to hide that comment's files from them as well.
- Checksums detect changes. They are not a signature.
- Evidlix does not scan files for malware or look for personal data inside text.
- Files with active content are marked in the index and not altered.
