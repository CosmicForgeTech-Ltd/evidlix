import { useEffect, useState } from 'react';
import type { EvidlixError } from '../../../../../src/shared/errors';
import type { Preset, RunRecord } from '../../../../../src/shared/types';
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
  when,
} from '../components';

export function History() {
  const [runs, setRuns] = useState<RunRecord[] | null>(null);
  const [error, setError] = useState<EvidlixError | null>(null);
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

  return (
    <>
      <Heading>History</Heading>
      <p className="lead">Your own exports. Packages are never stored, only these totals.</p>
      {error && <ErrorMessage error={error} title="History could not be loaded" />}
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
                    {run.manifestSha256 && (
                      <details>
                        <summary>Manifest checksum</summary>
                        <p className="code checksum">{run.manifestSha256}</p>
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
    </>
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
