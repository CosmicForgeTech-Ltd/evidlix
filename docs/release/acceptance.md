# Live acceptance

Automated tests use a synthetic Jira. This list covers what only a real site can show. **Nothing here has been run with the deployed app yet.** Two facts were checked by hand on a real site with synthetic data: rendered comments name the attachment together with its media ID, and a restricted comment reports its `visibility`.

Use a test site with synthetic data, two users (one without administrator rights), and a project with restricted comments, security levels and a service project if possible. Record the commit, Forge version, date, tester and result.

## Platform risks: test these first

| #   | Check                                                                     | Expected                                                                                   |
| --- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 1   | Export files of 1, 10, 25 and 50 MB                                       | Identical SHA-256 to the originals. If a size fails, lower `maxFileBytes`                  |
| 2   | Export about 1 GB in total in Chrome, Firefox, Safari and Edge            | Completes, or pauses with a clear message. Lower `maxTotalBytes` if needed                 |
| 3   | Look at comments in a software project and a service project              | `jsdPublic` is present. If not, public comments are left out and the rule needs a decision |
| 4   | Attach a file and paste an image inside a restricted comment; reply to it | Both files and the reply are left out                                                      |
| 5   | Open every page with the browser console open                             | No content policy errors; the worker starts                                                |
| 6   | Switch Jira between light and dark                                        | Colours follow                                                                             |
| 7   | Start from the issue navigator with a search and with selected items      | The selection is filled in                                                                 |

## Access and lifecycle

| #   | Check                                                                                                | Expected                                                        |
| --- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| 8   | `forge lint`, deploy, install, upgrade                                                               | No errors; only two permissions are requested                   |
| 9   | Two users with different permissions run the same search                                             | Each gets only their own items                                  |
| 9a  | With a finished package: restrict a comment, delete a file, remove access. Try to download each time | The package is withdrawn; building again leaves the content out |
| 9b  | With a finished package: change a rule, set the licence to inactive, sign out                        | Withdrawn, withdrawn, not started                               |
| 9c  | Continue one export in two tabs at once; open a record by code as a second user                      | One tab is refused; only title, totals and checksums are shown  |
| 10  | Remove access, delete an item and sign out during an export                                          | Item removed and reported; run pauses on sign-out and continues |
| 11  | A user without administrator rights calls `savePolicy` and `purgeSiteData` directly                  | Refused                                                         |
| 12  | Install on a second site                                                                             | No shared presets, history or rules                             |
| 12a | Delete all data while an export runs                                                                 | The export ends; nothing reappears in storage                   |
| 13  | Uninstall and reinstall                                                                              | Behaviour matches the administrator guide                       |

## Plans

| #   | Check                                                             | Expected                                                                           |
| --- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 14  | `forge install --upgrade --license trial`, `active`, `inactive`   | Trial and active: full limits. Inactive: preview limits; data can still be deleted |
| 15  | One real trial, purchase, renewal and cancellation after approval | Plan state follows                                                                 |

## People and performance

| #   | Check                                                              | Expected                                                                              |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| 16  | Preview of a normal search                                         | Under 5 seconds without throttling                                                    |
| 17  | 500 and 2,000 items                                                | Progress is visible; the result is complete or says why not                           |
| 17a | Time the check before a download of 2,000 items with many files    | Measured and acceptable, without long throttling                                      |
| 18  | NVDA with Firefox and VoiceOver with Safari through the whole flow | Every step can be completed and is announced                                          |
| 19  | Three pilot users                                                  | Each completes a first handover without help                                          |
| 20  | Practise a rollback and the emergency stop                         | Earlier behaviour returns; stored data still loads; exports are refused while stopped |

Record which checks failed and what changed because of them. A failed check in the first table can lower a published limit, so run it before anything is announced.
