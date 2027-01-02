import { useEffect, useState } from 'react';
import type { EvidlixError } from '../../../../../src/shared/errors';
import type {
  PackageRevision,
  Preset,
  ReviewRecord,
  RunRecord,
} from '../../../../../src/shared/types';
import { asError, call } from '../../adapter/bridge';
import { bytes } from '../../export/documents';
import {
  Button,
  count,
  Dialog,
  ErrorMessage,
  Heading,
  Loading,
  number,
  StateTag,
  TextField,
  when,
} from '../components';

const REVISION: Record<PackageRevision['status'], [string, string]> = {
  valid: ['Current', 'success'],
  replaced: ['Replaced', 'neutral'],
  withdrawn: ['Withdrawn', 'error'],
};

/** Every package that was made, newest first, so that a checksum can be looked up later. */
function Revisions({ revisions }: { revisions: readonly PackageRevision[] }) {
  return (
    <ul className="package-list">
      {[...revisions].reverse().map((entry) => {
        const [label, tone] = REVISION[entry.status];
        return (
          <li key={entry.revision}>
            Package {entry.revision} <span className={`tag state ${tone}`}>{label}</span>{' '}
            <StateTag state={entry.state} />
            <p className="hint">
              Created {when(entry.createdAt)}
              {entry.closedAt && `, ${label.toLowerCase()} ${when(entry.closedAt)}`}.{' '}
              {count(entry.counts.issuesIncluded, 'work item')},{' '}
              {count(entry.counts.commentsIncluded, 'comment')},{' '}
              {count(entry.counts.filesIncluded, 'file')} in{' '}
              {count(entry.partSizes.length, 'ZIP file')}. Downloaded{' '}
              {count(entry.downloads, 'time')}.
            </p>
            <p className="code checksum">{entry.manifestSha256}</p>
          </li>
        );
      })}
    </ul>
  );
}

export function History() {
  const [runs, setRuns] = useState<RunRecord[] | null>(null);
  const [error, setError] = useState<EvidlixError | null>(null);
  const [shared, setShared] = useState<{ code: string; run: RunRecord } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    call('listRuns').then(
      (found) => active && setRuns(found),
      (reason: unknown) => active && setError(asError(reason)),
    );
    return () => {
      active = false;
    };
  }, []);

  const change = async (runId: string, work: () => Promise<RunRecord>) => {
    setBusy(runId);
    setError(null);
    try {
      const next = await work();
      setRuns((current) => current?.map((run) => (run.runId === runId ? next : run)) ?? null);
    } catch (reason) {
      setError(asError(reason));
    } finally {
      setBusy(null);
    }
  };
  const share = ({ runId }: RunRecord) =>
    change(runId, async () => {
      const result = await call('shareRun', { runId });
      setShared(result);
      return result.run;
    });

  return (
    <>
      <Heading>History</Heading>
      <p className="lead">
        Your own exports. Packages are never stored, only their totals and checksums.
      </p>
      {error && <ErrorMessage error={error} title="History could not be loaded or changed" />}
      {!runs && !error && <Loading label="Loading history" />}
      {runs?.length === 0 && (
        <p className="empty">No exports yet. Create a handover to see it here.</p>
      )}
      {runs && runs.length > 0 && (
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Export history">
          <table>
            <thead>
              <tr>
                <th scope="col">Handover</th>
                <th scope="col">Result</th>
                <th scope="col">Started</th>
                <th scope="col">Work items</th>
                <th scope="col">Files</th>
                <th scope="col">Left out</th>
                <th scope="col">Failed</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.runId}>
                  <td>
                    {run.title}
                    {run.restrictedApproved && (
                      <span className="tag warning">Restricted content</span>
                    )}
                    {run.revisions.length > 0 && (
                      <details>
                        <summary>Packages and sharing</summary>
                        <Revisions revisions={run.revisions} />
                        <p className="hint">
                          {run.sharedUntil
                            ? `Shared for review until ${when(run.sharedUntil)}.`
                            : 'Only you can see this record.'}
                        </p>
                        <div className="actions">
                          <Button busy={busy === run.runId} onClick={() => void share(run)}>
                            {run.sharedUntil ? 'Create a new review code' : 'Share for review'}
                          </Button>
                          {run.sharedUntil && (
                            <Button
                              busy={busy === run.runId}
                              onClick={() =>
                                void change(run.runId, () =>
                                  call('unshareRun', { runId: run.runId }),
                                )
                              }
                            >
                              Stop sharing
                            </Button>
                          )}
                        </div>
                      </details>
                    )}
                  </td>
                  <td>
                    <StateTag state={run.state} />
                  </td>
                  <td className="nowrap">{when(run.startedAt)}</td>
                  <td>{number(run.counts.issuesIncluded)}</td>
                  <td className="nowrap">
                    {number(run.counts.filesIncluded)} ({bytes(run.counts.bytes)})
                  </td>
                  <td>{number(run.counts.omitted)}</td>
                  <td>{number(run.counts.failed)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ReviewShared />
      {shared && (
        <Dialog title="Review code" onClose={() => setShared(null)}>
          <p>
            A colleague can enter this code under History on this site. They see the title, results
            and checksums of “{shared.run.title}”, but no work items, no files and not your name.
          </p>
          <p className="code checksum">{shared.code}</p>
          <p className="hint">
            It works until {when(shared.run.sharedUntil ?? '')} or until you stop sharing. It is
            shown only once.
          </p>
          <div className="actions">
            <Button variant="primary" onClick={() => setShared(null)}>
              Done
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}

/** Lets a reviewer compare a received package with what was really made. */
function ReviewShared() {
  const [code, setCode] = useState('');
  const [record, setRecord] = useState<ReviewRecord | null>(null);
  const [error, setError] = useState<EvidlixError | null>(null);
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    setError(null);
    setRecord(null);
    try {
      setRecord(await call('getSharedRun', { code }));
    } catch (reason) {
      setError(asError(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-labelledby="review">
      <h2 id="review">Review someone else’s export</h2>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void open();
        }}
      >
        {error && error.field !== 'code' && (
          <ErrorMessage error={error} title="The record could not be opened" />
        )}
        <TextField
          label="Review code"
          hint="Ask the person who made the export for a code."
          value={code}
          autoComplete="off"
          spellCheck={false}
          error={error?.field === 'code' ? error.message : undefined}
          onChange={(event) => setCode(event.target.value)}
        />
        <div className="actions">
          <Button type="submit" busy={busy}>
            Open record
          </Button>
        </div>
      </form>
      <div role="status">
        {record && (
          <>
            <h3>{record.title}</h3>
            <p>
              <StateTag state={record.state} />
              {record.restrictedApproved && <span className="tag warning">Restricted content</span>}
            </p>
            <p className="hint">
              Started {when(record.startedAt)}. Readable until {when(record.sharedUntil)}.
            </p>
            <Revisions revisions={record.revisions} />
          </>
        )}
      </div>
    </section>
  );
}

export function Presets({
  presets,
  error,
  onDeleted,
}: {
  presets: readonly Preset[] | null;
  error: EvidlixError | null;
  onDeleted: (id: string) => void;
}) {
  const [target, setTarget] = useState<Preset | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<EvidlixError | null>(null);

  const remove = async (preset: Preset) => {
    setBusy(true);
    setFailure(null);
    try {
      await call('deletePreset', { id: preset.id });
      onDeleted(preset.id);
      setTarget(null);
    } catch (reason) {
      setFailure(asError(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Heading>Presets</Heading>
      <p className="lead">
        Reuse the same selection for recurring handovers. Only you can see your presets.
      </p>
      {error && <ErrorMessage error={error} title="Presets could not be loaded" />}
      {!presets && !error && <Loading label="Loading presets" />}
      {presets?.length === 0 && (
        <p className="empty">No presets yet. Save one from the review step of a new handover.</p>
      )}
      {presets && presets.length > 0 && (
        <ul className="list">
          {presets.map((preset) => (
            <li key={preset.id}>
              <div>
                <h2>{preset.name}</h2>
                <p>
                  {preset.scope?.type === 'filter' && `Filter: ${preset.scope.filterName}`}
                  {preset.scope?.type === 'jql' && <span className="code">{preset.scope.jql}</span>}
                  {!preset.scope && 'No saved work item selection'}
                </p>
                <p className="hint">
                  {count(preset.content.fields.length, 'field')}
                  {preset.content.includeComments && ', comments'}
                  {preset.content.includeAttachments &&
                    `, files (${preset.content.attachmentExtensions.join(', ') || 'all types'})`}
                  . Saved {when(preset.updatedAt)}.
                </p>
              </div>
              <Button onClick={() => setTarget(preset)} aria-label={`Delete ${preset.name}`}>
                Delete
              </Button>
            </li>
          ))}
        </ul>
      )}
      {target && (
        <Dialog title={`Delete “${target.name}”?`} onClose={() => setTarget(null)}>
          <p>This cannot be undone. Exports you already made are not affected.</p>
          {failure && <ErrorMessage error={failure} title="The preset was not deleted" />}
          <div className="actions">
            <Button variant="danger" busy={busy} onClick={() => void remove(target)}>
              Delete preset
            </Button>
            <Button onClick={() => setTarget(null)}>Cancel</Button>
          </div>
        </Dialog>
      )}
    </>
  );
}
