# Evidlix

Permission-aware Jira evidence export and client handover, by CosmicForge Tech Limited.

Evidlix is a Forge app for Jira Cloud. You select work items, choose exactly which fields, comments and files may leave Jira, review the result, and download a ZIP that the recipient can read without Jira. The package says what was left out and why, and carries a checksum for every file.

- Reads Jira only as the person using it. Live permission testing is a release gate.
- Leaves out restricted and internal content unless an administrator allows it and the user approves it for that one handover.
- Builds the package in the browser. No work item content is stored or sent to CosmicForge or anyone else.
- Checks access, plan and site rules again before every download.

**Status:** built and tested against a synthetic Jira. Registered and installed on Forge staging. Live acceptance, production and Marketplace approval are pending. See [requirements](docs/requirements.md) and [live acceptance](docs/release/acceptance.md).

## Documentation

| For                            | Read                                                                                                                        |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Users                          | [User guide](docs/user-guide.md)                                                                                            |
| Jira administrators            | [Administrator guide](docs/admin-guide.md)                                                                                  |
| Security and privacy reviewers | [Data and security](docs/data-and-security.md), [reporting a vulnerability](SECURITY.md)                                    |
| Engineers                      | [Architecture](docs/architecture.md), [requirements](docs/requirements.md)                                                  |
| Release owners                 | [Runbook](docs/release/runbook.md), [live acceptance](docs/release/acceptance.md), [listing draft](docs/release/listing.md) |

## Development

Needs Node.js 22.23.4 or later.

```sh
npm ci
npm run check                    # format, lint, types, manifest, secrets, unit tests
npx playwright install chromium  # once
npm run build && npm run test:e2e
```

The browser tests run the production build in a sandboxed frame under Forge's default content policy, with the real backend service and a synthetic Jira. They need no Atlassian account.

Use only synthetic data in this repository, which is public. `npm run secrets:check` runs in CI.

Work happens on `staging`. `main` holds released code.

## Licence

Proprietary. See [LICENSE](LICENSE).
