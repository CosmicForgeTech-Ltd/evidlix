# User guide

## Create a handover

1. Open **Apps > Evidlix**. Or search for work items in the issue navigator and choose **Apps > Prepare handover with Evidlix**.
2. Choose work items with a saved filter, a JQL query or a list of keys. Select **Find work items**.
3. Choose fields, comments and files. Nothing is selected for you. **Add common fields** picks summary, description, status, type, priority and creation date.
4. Review the list. Clear any work item or file that should stay inside, and enter a title.
5. Confirm that you may share the selection, then select **Create package**. Keep the page open.
6. Download the package within 24 hours and with the page still open and send it yourself. Send the manifest checksum separately, for example by email.

Before every download Evidlix checks again that you can still see everything in the package and that your plan and the site rules allow it. If not, it discards the package and offers **Build again**. It cannot call back files you already downloaded.

Save your choices with **Save as preset** on the review step. Presets are private to you. They never include a list of keys or approval for restricted content.

## What is left out

- Comments restricted to a group or role, and internal comments of a service project
- Files attached to those comments
- Work items with a security level

Replies follow the comment they answer. If Evidlix is not sure whether a file belongs to a restricted comment, it leaves the file out.

If your administrator allows it, you can include these after approving each kind for that handover.

After the export, **Download the internal report** lists everything that was left out by name. Keep it inside your team.

## Results

| Result       | Meaning                                                     | What to do                                                 |
| ------------ | ----------------------------------------------------------- | ---------------------------------------------------------- |
| Complete     | Everything you approved is included                         | Send the package                                           |
| Partial      | Something you selected is missing. The package says so      | Check the reasons. **Retry failed items** if it is offered |
| Withdrawn    | Access, content or rules changed after the package was made | **Build again**                                            |
| Paused       | The export waits for you                                    | **Continue export**                                        |
| Not finished | The page was closed before the end                          | Start again                                                |
| Failed       | No work item could be included                              | Check your access and selection                            |
| Stopped      | You ended the export without a package                      | Start again                                                |

## Problems

| Message or symptom                                | Cause                                                              | What to do                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------- |
| No work items match, or you cannot see them       | Empty search, or no permission                                     | Run the same search in Jira                                |
| Only the first N are included                     | The search finds more than the limit                               | Narrow the search or make two handovers                    |
| Jira asked us to slow down                        | Jira limits how fast apps read                                     | Wait. If the export pauses, continue later in the same tab |
| Files are missing although comments are public    | Evidlix could not tell whether they belong to a restricted comment | Ask your administrator about allowing restricted content   |
| Damaged or failed download                        | Connection problem                                                 | **Retry failed items**                                     |
| This browser could not build the package          | Not enough memory                                                  | Close tabs or select fewer files                           |
| This package can no longer be downloaded          | Something in it changed, or you lost access                        | **Build again**                                            |
| The download did not start                        | Jira or Evidlix could not be reached for the check                 | Try again. The package is still there                      |
| Some content could not be shown outside Jira      | Macros, app content or special fields                              | Open the item in Jira. Trying again does not help          |
| Exports are paused while a problem is being fixed | CosmicForge stopped exports in an emergency                        | Try later. Your history is safe                            |
| This export was continued elsewhere               | It was continued in another tab                                    | Use the other tab                                          |
| Your session ended                                | You were signed out of Jira                                        | Sign in from another tab, then **Continue export**         |

If you need help, use the support link on the Marketplace listing and quote the reference shown with the error. Do not send packages or client data.

## Have an export reviewed

Under **History**, open **Packages and sharing** and choose **Share for review**. Give the code to a colleague who uses Evidlix on the same site. They enter it under **Review someone else’s export** and see the title, results and checksums, so they can confirm that a package is the one you made. They see no work items, no files and not your name. The code works for 30 days. **Stop sharing** ends it at once.

## For recipients

Extract every ZIP file into one folder and open `index.html`. It works offline and contains no scripts.

To check that nothing changed, run this in the folder:

- macOS or Linux: `shasum -a 256 -c SHA256SUMS`
- Windows PowerShell, for one file: `Get-FileHash manifest.json`, and compare it with `SHA256SUMS`

To check that it is the package the sender made, compare the SHA-256 of `manifest.json` with the checksum they sent you.

Attached files are exact copies from Jira. Open them with the same care as any file from outside.
