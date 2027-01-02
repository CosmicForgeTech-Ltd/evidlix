import type { RunLimits } from '../../../../../src/shared/types';
import { bytes } from '../../export/documents';
import { Heading, number } from '../components';

export function Help({ limits, version }: { limits: RunLimits; version: string }) {
  return (
    <div className="prose">
      <Heading>Help</Heading>
      <h2>Create a handover</h2>
      <ol>
        <li>Choose work items with a saved filter, a JQL query or a list of keys.</li>
        <li>Select the fields, comments and files the recipient should get.</li>
        <li>Review the list, exclude anything that should stay inside, and confirm.</li>
        <li>Download the package and send it yourself. Send the manifest checksum separately.</li>
      </ol>
      <h2>What the recipient gets</h2>
      <p>
        A ZIP file they can open without Jira. It has a first page, one page per work item, a
        spreadsheet, the files, and a manifest with a checksum for every file. It also says what was
        left out and why, without revealing names of withheld items.
      </p>
      <h2>What the results mean</h2>
      <dl className="facts">
        <dt>Complete</dt>
        <dd>Everything you approved is included.</dd>
        <dt>Partial</dt>
        <dd>
          Something you selected is missing, for example because a download failed, you lost access
          or a limit was reached.
        </dd>
        <dt>Withdrawn</dt>
        <dd>
          Access, content or rules changed after the package was made, so it can no longer be
          downloaded. Build it again.
        </dd>
        <dt>Failed</dt>
        <dd>No work item could be included, so there is no package.</dd>
        <dt>Stopped</dt>
        <dd>You ended the export without creating a package.</dd>
        <dt>Not finished</dt>
        <dd>The page was closed before the export ended.</dd>
      </dl>
      <h2>Common problems</h2>
      <h3>Comments or files are missing</h3>
      <p>
        Restricted and internal comments are left out, and so are files attached to them. If Evidlix
        cannot tell whether something is restricted, it leaves it out and marks the package as
        partial. An administrator can allow exceptions.
      </p>
      <h3>A download takes a moment to start</h3>
      <p>
        Before every download Evidlix asks Jira again whether you can still see everything in the
        package, and checks your plan and the site rules. If something changed, the package is
        discarded and you can build a new one. Copies that were already downloaded cannot be taken
        back.
      </p>
      <h3>Some content could not be shown outside Jira</h3>
      <p>
        Macros, app content and some special fields have no readable form outside Jira. The package
        marks each place and counts as partial. Trying again does not change this.
      </p>
      <h3>Jira asks to slow down</h3>
      <p>
        Jira limits how quickly apps can read data. Evidlix waits and continues by itself. After a
        long wait it pauses so you can continue later in the same tab.
      </p>
      <h3>A file does not match its size in Jira</h3>
      <p>The download was damaged, so the file is left out. Choose “Retry failed items”.</p>
      <h3>The page was closed during an export</h3>
      <p>Nothing was saved. Start the export again.</p>
      <h2>Let a colleague review an export</h2>
      <p>
        Open History, choose “Packages and sharing” and then “Share for review”. The code lets
        another licensed user of this site read the results and checksums of that one export. It
        never opens work items or files.
      </p>
      <h2>Limits</h2>
      <p>
        One handover holds up to {number(limits.maxIssues)} work items and {number(limits.maxFiles)}{' '}
        files, {bytes(limits.maxTotalBytes)} in total and {bytes(limits.maxFileBytes)} per file.
        Worklogs, linked work items, change history and macros are not exported.
      </p>
      <h2>Support</h2>
      <p>
        Use the support link on the Evidlix page in the Atlassian Marketplace. Include the reference
        shown with the error. Do not send packages or client data.
      </p>
      <p className="hint">Evidlix {version}, by CosmicForge Tech Limited</p>
    </div>
  );
}
