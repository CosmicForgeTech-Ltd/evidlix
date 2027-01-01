# User guide

## Create a handover

1. Open **Apps > Evidlix**. Or search for work items in the issue navigator and choose **Apps > Prepare handover with Evidlix**.
2. Choose work items with a saved filter, a JQL query or a list of keys. Select **Find work items**.
3. Choose fields, comments and files. Nothing is selected for you. **Add common fields** picks summary, description, status, type, priority and creation date.
4. Review the list. Clear any work item or file that should stay inside, and enter a title.
5. Confirm that you may share the selection, then select **Create package**. Keep the page open.
6. Download the package and send it yourself. Send the manifest checksum separately, for example by email.

Save your choices with **Save as preset** on the review step. Presets are private to you. They never include a list of keys or approval for restricted content.

## What is left out

- Comments restricted to a group or role, and internal comments of a service project
- Files attached to those comments
- Work items with a security level

If your administrator allows it, you can include these after approving each kind for that handover.

After the export, **Download the internal report** lists everything that was left out by name. Keep it inside your team.

## Results

| Result   | Meaning                                                | What to do                                                 |
| -------- | ------------------------------------------------------ | ---------------------------------------------------------- |
| Complete | Everything you approved is included                    | Send the package                                           |
| Partial  | Something you selected is missing. The package says so | Check the reasons. **Retry failed items** if it is offered |
| Failed   | No work item could be included                         | Check your access and selection                            |
| Stopped  | You ended the export without a package                 | Start again                                                |

## Problems

| Message or symptom                             | Cause                                                              | What to do                                                 |
| ---------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------- |
| No work items match, or you cannot see them    | Empty search, or no permission                                     | Run the same search in Jira                                |
| Only the first N are included                  | The search finds more than the limit                               | Narrow the search or make two handovers                    |
| Jira asked us to slow down                     | Jira limits how fast apps read                                     | Wait. If the export pauses, continue later in the same tab |
| Files are missing although comments are public | Evidlix could not tell whether they belong to a restricted comment | Ask your administrator about allowing restricted content   |
| Damaged or failed download                     | Connection problem                                                 | **Retry failed items**                                     |
| This browser could not build the package       | Not enough memory                                                  | Close tabs or select fewer files                           |
| Access needs to be checked again               | The package is over 30 minutes old                                 | **Check access and rebuild**                               |
| Your session ended                             | You were signed out of Jira                                        | Sign in from another tab, then **Continue export**         |

If you need help, use the support link on the Marketplace listing and quote the reference shown with the error. Do not send packages or client data.

## For recipients

Extract every ZIP file into one folder and open `index.html`. It works offline and contains no scripts.

To check that nothing changed, run this in the folder:

- macOS or Linux: `shasum -a 256 -c SHA256SUMS`
- Windows PowerShell, for one file: `Get-FileHash manifest.json`, and compare it with `SHA256SUMS`

To check that it is the package the sender made, compare the SHA-256 of `manifest.json` with the checksum they sent you.

Attached files are exact copies from Jira. Open them with the same care as any file from outside.
