# Security

## Reporting a vulnerability

Use **Report a vulnerability** on the Security tab of this repository. Do not open a public issue, and do not include client data or packages.

> Release owner: enable private vulnerability reporting in the repository settings and add the company's security contact here before launch.

We ask for reasonable time to fix a problem before it is published. We follow the fix times in Atlassian's security requirements for Marketplace apps.

## Supported versions

The version deployed on the Atlassian Marketplace. Forge delivers updates to every site.

## Dependencies

Versions are exact and locked. CI fails on known high or critical vulnerabilities, on every push and, once it runs from `main`, every week. Automatic update pull requests are off because this repository keeps only the branches `staging` and `main`; updates are reviewed monthly.

> Release owner: turn on Dependabot alerts, secret scanning and push protection in the repository settings. They create no branches.

## How the app is protected

See [data and security](docs/data-and-security.md).
