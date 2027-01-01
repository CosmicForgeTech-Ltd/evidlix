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

New rules apply to exports started afterwards. These rules help people avoid mistakes. They do not replace Jira permissions: someone who can see a field in Jira can also copy it by other means.

## Subscription

Atlassian handles trials, billing and cancellation. Without a subscription, people can still make small handovers and delete their data.

## Delete data

- Each user: **Plan and data > Delete my presets and history**
- Whole site: **Delete all data** on the administrator page, confirmed by typing `DELETE`
- Uninstalling: Atlassian deletes the app's storage after its retention period (28 days when last checked)

Packages that people already downloaded are outside Evidlix's control.
