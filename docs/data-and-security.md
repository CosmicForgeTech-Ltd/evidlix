# Data and security

Basis for the privacy notice and Atlassian's security questionnaire.

## Data inventory

| Data                                                                 | Where                                              | Kept                                           |
| -------------------------------------------------------------------- | -------------------------------------------------- | ---------------------------------------------- |
| Work items, comments, files, packages, internal report               | The user's browser memory, then their own download | Until the tab closes                           |
| Presets: name, filter name or JQL, field IDs, file rules             | Forge storage for the site                         | 365 days after the last save, or until deleted |
| History: title, result, totals, manifest checksum, dates, plan state | Forge storage for the site                         | 90 days by default (administrator setting)     |
| Site rules                                                           | Forge storage for the site                         | Until deleted or uninstalled                   |
| Owner of a preset or history entry                                   | A hash of site ID and account ID                   | With the record                                |
| Logs: action, duration, error code, random reference                 | Forge logs                                         | Atlassian's log retention                      |

Titles, preset names and JQL are typed by users and may contain personal or client names. The owner hash is a pseudonym, not anonymous: someone who already knows an account ID and site ID could recompute it.

Not collected: analytics, email addresses, account IDs, work item content, card details. Sub-processor: Atlassian, as the host. Data residency follows Forge storage.

## Threats and controls

| Threat                                                  | Control                                                                                                                          |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Exporting more than the user may see                    | All Jira reads run as the user; access is checked again before packaging and after 30 minutes                                    |
| Restricted content reaching a client                    | Left out by default; site rule plus approval; uncertain cases are left out; tests search the whole package for leaks             |
| Names of hidden items leaking through the omission list | The package gives only type, reason and count                                                                                    |
| One user or site reading another's settings             | Identity comes from the Forge context, never the request; storage is isolated per installation; negative tests                   |
| Changing site rules without permission                  | Administrator permission is checked with Jira on every change                                                                    |
| Avoiding plan limits                                    | The backend decides the plan from Atlassian's licence; the browser receives limits. See below                                    |
| Scripts in Jira text                                    | Text is escaped; only known formatting is written; links are limited to safe schemes; packages have a policy that blocks scripts |
| Formulas in the CSV                                     | Cells that start like a formula are neutralised                                                                                  |
| Dangerous file names or archive paths                   | Names are rebuilt from safe characters, prefixed with the file ID, and checked again in the ZIP writer                           |
| Tampering after delivery                                | SHA-256 per file and a manifest checksum sent separately                                                                         |
| Dependency or pipeline compromise                       | Exact versions, lockfile, audit, pinned actions, read-only tokens, separate deploy credentials                                   |

## Known limits

- The export runs in the browser, so a technically skilled user can change their own copy of the limits. They still see only what Jira shows them, and the backend refuses to record oversized runs.
- Checksums detect changes. They are not a signature.
- Evidlix does not scan files for malware or look for personal data inside text.
- Files with active content are marked in the index and not altered.
