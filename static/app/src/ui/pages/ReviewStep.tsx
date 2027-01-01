import { useMemo, useState } from 'react';
import type { EvidlixError } from '../../../../../src/shared/errors';
import type { ContentSelection, RunLimits } from '../../../../../src/shared/types';
import { fileExclusion, fits } from '../../domain/files';
import { REASONS, type Preview } from '../../domain/model';
import { bytes } from '../../export/documents';
import {
  Button,
  Checkbox,
  count,
  ErrorMessage,
  Heading,
  Message,
  number,
  TextField,
} from '../components';
import type { Draft } from '../draft';
import { ScopeNotices } from './ContentStep';

const PAGE = 25;

export function ReviewStep({
  draft,
  content,
  preview,
  limits,
  excludedIssues,
  excludedFiles,
  error,
  onChange,
  onExclude,
  onSavePreset,
  onBack,
  onExport,
}: {
  draft: Draft;
  content: ContentSelection;
  preview: Preview;
  limits: RunLimits;
  excludedIssues: ReadonlySet<string>;
  excludedFiles: ReadonlySet<string>;
  error: EvidlixError | null;
  onChange: (change: Partial<Draft>) => void;
  onExclude: (issues: ReadonlySet<string>, files: ReadonlySet<string>) => void;
  onSavePreset: () => void;
  onBack: () => void;
  onExport: () => void;
}) {
  const [page, setPage] = useState(0);
  const [approved, setApproved] = useState(false);
  const { handover, restricted } = draft;

  const totals = useMemo(() => {
    let issues = 0;
    let overLimit = 0;
    const sum = { count: 0, bytes: 0 };
    for (const issue of preview.issues) {
      if (excludedIssues.has(issue.id) || (issue.secured && !restricted.issues)) continue;
      issues += 1;
      if (!content.includeAttachments) continue;
      for (const file of issue.files) {
        if (fileExclusion(file, content, limits, excludedFiles)) continue;
        if (fits(sum, file.size, limits)) {
          sum.count += 1;
          sum.bytes += file.size;
        } else overLimit += 1;
      }
    }
    return { issues, files: sum.count, bytes: sum.bytes, overLimit };
  }, [preview, content, limits, excludedIssues, excludedFiles, restricted.issues]);

  // Any change to the selection needs a fresh confirmation.
  const exclude = (issues: ReadonlySet<string>, files: ReadonlySet<string>) => {
    setApproved(false);
    onExclude(issues, files);
  };
  const toggled = (set: ReadonlySet<string>, id: string) => {
    const next = new Set(set);
    if (!next.delete(id)) next.add(id);
    return next;
  };
  const edit = (change: Partial<Draft['handover']>) =>
    onChange({ handover: { ...handover, ...change } });

  const pages = Math.max(1, Math.ceil(preview.issues.length / PAGE));
  const rows = preview.issues.slice(page * PAGE, (page + 1) * PAGE);
  const titleError = error?.field === 'title' ? error.message : undefined;

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onExport();
      }}
    >
      <Heading>Review the handover</Heading>
      {error && !titleError && <ErrorMessage error={error} title="The export could not start" />}
      <ScopeNotices preview={preview} />

      <dl className="totals">
        <div>
          <dt>Work items</dt>
          <dd>{number(totals.issues)}</dd>
        </div>
        <div>
          <dt>Fields</dt>
          <dd>{content.fields.length || 'Key only'}</dd>
        </div>
        <div>
          <dt>Comments</dt>
          <dd>{content.includeComments ? 'Yes' : 'No'}</dd>
        </div>
        <div>
          <dt>Files</dt>
          <dd>
            {content.includeAttachments
              ? `Up to ${number(totals.files)} (${bytes(totals.bytes)})`
              : 'No'}
          </dd>
        </div>
      </dl>
      {totals.overLimit > 0 && (
        <Message tone="warning" title={`${count(totals.overLimit, 'file')} over the limit`}>
          <p>
            One handover holds up to {number(limits.maxFiles)} files and{' '}
            {bytes(limits.maxTotalBytes)}. Exclude files or split the work into two handovers.
          </p>
        </Message>
      )}
      {(restricted.comments || restricted.attachments || restricted.issues) && (
        <Message tone="warning" title="This handover includes restricted content">
          <p>People outside your team will be able to read content that is limited in Jira.</p>
        </Message>
      )}

      <section>
        <h2 id="selection">Selected work items</h2>
        <div className="table-wrap" tabIndex={0} role="region" aria-labelledby="selection">
          <table>
            <thead>
              <tr>
                <th scope="col">Include</th>
                <th scope="col">Key</th>
                <th scope="col">Summary</th>
                {content.includeAttachments && <th scope="col">Files</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((issue) => {
                const secured = issue.secured && !restricted.issues;
                const included = !secured && !excludedIssues.has(issue.id);
                return (
                  <tr key={issue.id} className={included ? undefined : 'excluded'}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Include ${issue.key}`}
                        checked={included}
                        disabled={secured}
                        onChange={() => exclude(toggled(excludedIssues, issue.id), excludedFiles)}
                      />
                    </td>
                    <td className="nowrap">{issue.key}</td>
                    <td>
                      {issue.summary}
                      {issue.secured && <span className="tag warning">Security level</span>}
                    </td>
                    {content.includeAttachments && (
                      <td>
                        {issue.files.length === 0 ? (
                          <span className="hint">None</span>
                        ) : (
                          <details>
                            <summary>{count(issue.files.length, 'file')}</summary>
                            {issue.files.map((file) => {
                              const reason = fileExclusion(file, content, limits, excludedFiles);
                              const fixed = reason !== null && reason !== 'USER_EXCLUDED';
                              return (
                                <Checkbox
                                  key={file.id}
                                  label={file.filename}
                                  hint={`${bytes(file.size)}${fixed ? `. ${REASONS[reason]}` : ''}`}
                                  checked={included && reason === null}
                                  disabled={!included || fixed}
                                  onChange={() =>
                                    exclude(excludedIssues, toggled(excludedFiles, file.id))
                                  }
                                />
                              );
                            })}
                          </details>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <nav className="row pager" aria-label="Work item pages">
            <Button disabled={page === 0} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            <span aria-live="polite">
              Page {page + 1} of {pages}
            </span>
            <Button disabled={page === pages - 1} onClick={() => setPage(page + 1)}>
              Next
            </Button>
          </nav>
        )}
      </section>

      <section aria-labelledby="details">
        <h2 id="details">Handover details</h2>
        <p className="hint">These appear on the first page of the package.</p>
        <div className="columns">
          <TextField
            label="Title"
            required
            maxLength={120}
            value={handover.title}
            error={titleError}
            onChange={(event) => edit({ title: event.target.value })}
          />
          <TextField
            label="Prepared for"
            maxLength={120}
            value={handover.recipient}
            onChange={(event) => edit({ recipient: event.target.value })}
          />
          <TextField
            label="Prepared by"
            maxLength={120}
            value={handover.preparedBy}
            onChange={(event) => edit({ preparedBy: event.target.value })}
          />
        </div>
        <TextField
          label="Note to the recipient"
          multiline
          maxLength={4000}
          value={handover.note}
          onChange={(event) => edit({ note: event.target.value })}
        />
      </section>

      <Checkbox
        label="I have checked this selection and may share it with the recipient"
        checked={approved}
        onChange={(event) => setApproved(event.target.checked)}
      />
      <div className="actions">
        <Button type="submit" variant="primary" disabled={!approved || totals.issues === 0}>
          Create package
        </Button>
        <Button onClick={onBack}>Back</Button>
        <Button variant="subtle" onClick={onSavePreset}>
          Save as preset
        </Button>
      </div>
      {totals.issues === 0 && <p className="hint">Include at least one work item to continue.</p>}
    </form>
  );
}
