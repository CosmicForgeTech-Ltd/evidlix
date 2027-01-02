# Release evidence

Add one row per release candidate. CI run pages hold the logs and the build checksum.

| Date       | Commit                                     | CI run                                                                        | Forge environment and version                                                                                       | Live acceptance | Approved by |
| ---------- | ------------------------------------------ | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | --------------- | ----------- |
| 2027-01-02 | `b844a3191731fd88c2a2324ecafb4a190ce56e33` | [CI](https://github.com/CosmicForgeTech-Ltd/evidlix/actions/runs/53277239925) | [Staging install](https://github.com/CosmicForgeTech-Ltd/evidlix/actions/runs/53277239977), 2.0.0 reported by owner | pending         | none        |

## Measured limits

In Chromium on Linux with 4 cores and 15 GB of memory, with the production build and a synthetic Jira. Repeat with `VOLUME=1 npm run test:e2e -- volume`. These figures leave out Jira, the network and the real Forge bridge, so live checks 1, 2, 17 and 17a still decide.

| Case                              | Package              | Time to build | Check before download |
| --------------------------------- | -------------------- | ------------: | --------------------: |
| 2,000 work items with a file each | 1 ZIP file, 99 MB    |          11 s |                 1.3 s |
| 20 files of 50 MB                 | 5 ZIP files, 1000 MB |          94 s |                 0.1 s |

Files of 1, 10, 25 and 50 MB are compared by checksum in every CI run.

## Automated coverage

At version 1.0.0: export correctness and checksums, 500 and 2,000 items, restricted content, lost access, throttling, retries, licence states, isolation between users and sites, injection and path safety, keyboard use, accessibility rules (axe, WCAG 2.2 AA) in light and dark at 1280 and 360 pixels, and the default Forge content policy.

Known limitations: [requirements](../requirements.md) and [data and security](../data-and-security.md#known-limits).
