# Administrator guide

## Install

Evidlix asks for two permissions.

| Permission                             | Why                                                                              |
| -------------------------------------- | -------------------------------------------------------------------------------- |
| View Jira work data (`read:jira-work`) | Read work items, comments, files, fields and filters as the person using the app |
| App storage (`storage:app`)            | Keep presets, export totals and your rules                                       |

It cannot change Jira data and connects to no outside service.

## Set the rules

Open **Jira settings > Apps > Evidlix**. Only Jira administrators can change these. They apply to everyone.

| Rule                                                      | Default |
| --------------------------------------------------------- | ------- |
| Let people include restricted content after confirming it | Off     |
| Fields nobody can export                                  | None    |
| Work items per handover                                   | 2,000   |
| Largest file                                              | 50 MB   |
| Keep history for                                          | 90 days |

New rules apply at once. An export that is still running is checked against them when it ends, and a finished package before every download. A package that breaks a new rule is withdrawn. These rules help people avoid mistakes. They do not replace Jira permissions: someone who can see a field in Jira can also copy it by other means.

## See how it is used

**Use on this site** shows totals for the period you keep history: results, packages, downloads, and how often Jira asked Evidlix to slow down or did not respond. It names nobody. If Jira often asks to slow down, advise people to make smaller handovers or to spread them out.

Users can share the record of one export with a review code. It works only on this site and never opens work items or files. **Delete all data** also ends every code.

## Subscription

Atlassian handles trials, billing and cancellation. Without a subscription, people can still make small handovers, see their history and delete their data. Larger packages that are still open in a browser can no longer be downloaded.

## Delete data

- Each user: **Plan and data > Delete my presets and history**
- Whole site: **Delete all data** on the administrator page, confirmed by typing `DELETE`
- Uninstalling: Atlassian deletes the app's storage after its retention period (28 days when last checked). Delete all data first if you want it gone sooner. Reinstalling starts empty

Atlassian can restore deleted app data on request for up to 21 days. Exports that are still open end when their data is deleted.

Packages that people already downloaded are outside Evidlix's control.
