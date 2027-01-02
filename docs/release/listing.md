# Marketplace listing draft

Not submitted. Check the limits and asset sizes again before submission. Price, publisher details and links are added by the release owner.

**Name:** Evidlix: Evidence Export and Client Handover for Jira

**Tagline:** Hand over approved Jira work to clients, with every omission explained

**Summary:** Choose work items, fields, comments and files, review them, and download a package clients can open without Jira. Restricted content stays out by default, and every file has a checksum.

## Highlights

1. **Share only what you approve.** Nothing is selected by default. Restricted comments, their files and secured work items stay out unless an administrator allows it and you approve it.
2. **See what is missing.** If a download fails, access is lost or content cannot be shown outside Jira, the package is marked as partial and gives the reason.
3. **Readable without Jira.** Clients get web pages, a spreadsheet, the original files and a list of checksums. It works offline.

## Description

Evidlix prepares client and audit handovers from Jira Cloud. Pick work items with a filter, JQL or keys. Choose the exact fields, comments and files. Review the list, exclude what should stay inside, and download a ZIP file.

Access is checked again before every download. Packages are built in your browser. Forge stores presets and export records, including titles and saved queries. Work item bodies and attachments stay in the browser during packaging. It reads Jira with your own permissions and cannot change anything.

Review the limits shown under Plan and data before exporting. Your browser and Jira may limit large exports. Worklogs, linked work items, change history and PDF output are not included. Evidlix is not a backup tool.

## Assets

In `assets/`: logo (144 × 144), banner (1120 × 548) and screenshots (1840 × 900).

**The screenshots are drafts.** They show the real app running in the test harness with synthetic data, not inside Jira. Replace them with screenshots from the test site before submission. Create them again with `SCREENS=<folder> npm run test:e2e -- screens`.

## Set up the price

Done by the release owner, after approval.

1. In the partner portal choose **Paid via Atlassian**. Atlassian handles billing and the trial. Evidlix has no billing of its own.
2. Enter the approved prices. Do not put them in this repository.
3. Licensing must be enabled in the production version. `npm run manifest:check` enforces it.
4. Run live checks 14 and 15.

## Release notes for 1.0.0

First release.

- Prepare handovers from a saved filter, JQL, keys or the issue navigator
- Choose fields, comments and files; restricted content stays out by default
- Web pages, CSV, original files, manifest and checksums in a ZIP file
- Access, plan and site rules are checked before every download
- History with every package, and review codes for colleagues
- Site rules, usage totals and data deletion for administrators

Known limits: see [requirements](../requirements.md#limits) and [data and security](../data-and-security.md#known-limits).

## Needed for submission

- Verified partner profile, company email, bank and tax details
- Support address, privacy notice, terms and documentation links
- Security questionnaire, answered from [data and security](../data-and-security.md)
- Name and trademark check
- Passed [live acceptance](acceptance.md)
