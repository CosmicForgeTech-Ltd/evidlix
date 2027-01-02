import { useEffect, useMemo, useState } from 'react';
import { groupByReason } from '../../domain/ledger';
import { REASONS } from '../../domain/model';
import { bytes } from '../../export/documents';
import type { Progress } from '../../jobs/exportRun';
import { Button, count, ErrorMessage, Heading, Loading, Message, number } from '../components';
import type { Download, useExport } from '../useExport';

const PHASES: Record<Progress['phase'], string> = {
  content: 'Reading work items',
  files: 'Downloading files',
  verify: 'Checking access again',
};

const NOUNS = {
  issue: ['work item', 'work items'],
  comment: ['comment', 'comments'],
  attachment: ['file', 'files'],
  field: ['field value', 'field values'],
  content: ['field or comment', 'fields or comments'],
} as const;

export function ExportStep({
  job,
  onBack,
  onNew,
}: {
  job: ReturnType<typeof useExport>;
  onBack: () => void;
  onNew: () => void;
}) {
  const { status } = job;

  if (status.step === 'running') {
    return (
      <Running
        progress={status.progress}
        throttledUntil={status.throttledUntil}
        onCancel={job.cancel}
      />
    );
  }
  if (status.step === 'packing') {
    return (
      <>
        <Heading>Creating the package</Heading>
        <Loading label="Building files and checksums" />
      </>
    );
  }
  if (status.step === 'paused') {
    const stopped = status.error.code === 'CANCELLED';
    return (
      <>
        <Heading>{stopped ? 'Export stopped' : 'Export paused'}</Heading>
        {stopped ? (
          <p className="lead">Nothing was lost. Continue where you stopped, or start over.</p>
        ) : (
          <ErrorMessage error={status.error} title="The export could not continue" />
        )}
        {status.error.retryAfterMs && (
          <p>Jira asks to wait about {Math.ceil(status.error.retryAfterMs / 60_000)} minutes.</p>
        )}
        <div className="actions">
          {status.resumable && (
            <Button variant="primary" onClick={() => void job.resume()}>
              Continue export
            </Button>
          )}
          {status.hasContent && (
            <Button onClick={() => void job.packPartial()}>Package what was collected</Button>
          )}
          <Button variant="subtle" onClick={onBack}>
            Back to review
          </Button>
        </div>
      </>
    );
  }
  if (status.step === 'withdrawn') {
    return (
      <>
        <Heading>This package can no longer be downloaded</Heading>
        <ErrorMessage error={status.error} title="The package was discarded" />
        <p>
          Build it again to get a package with what you may share now. Copies you already downloaded
          are not affected, so replace them if you sent them.
        </p>
        <div className="actions">
          <Button variant="primary" onClick={() => void job.resume()}>
            Build again
          </Button>
          <Button onClick={onNew}>New handover</Button>
        </div>
      </>
    );
  }
  if (status.step === 'ready') {
    return <Result status={status} job={job} onNew={onNew} />;
  }
  return null;
}

function Running({
  progress,
  throttledUntil,
  onCancel,
}: {
  progress: Progress | null;
  throttledUntil: number;
  onCancel: () => void;
}) {
  const waiting = useIsFuture(throttledUntil);
  const phase = progress ? PHASES[progress.phase] : 'Starting';
  const files = progress !== null && progress.phase !== 'content';
  const done = files ? progress.filesDone : (progress?.issuesDone ?? 0);
  const total = files ? progress.filesTotal : (progress?.issuesTotal ?? 0);
  return (
    <>
      <Heading>Export in progress</Heading>
      <p className="lead">Keep this page open. Nothing is saved until you download the package.</p>
      <div className="progress">
        <p role="status">{waiting ? 'Jira asked us to slow down. Continuing shortly' : phase}</p>
        <progress
          aria-label={phase}
          value={total > 0 ? done : undefined}
          max={total || undefined}
        />
        <p className="hint">
          {progress && !files && `${number(done)} of ${count(total, 'work item')}`}
          {files &&
            `${number(done)} of ${count(total, 'file')}, ${bytes(progress.bytesDone)} of ${bytes(progress.bytesTotal)}`}
        </p>
      </div>
      <div className="actions">
        <Button onClick={onCancel}>Stop</Button>
      </div>
    </>
  );
}

function useIsFuture(time: number): boolean {
  const [past, setPast] = useState(0);
  useEffect(() => {
    const timer = setTimeout(() => setPast(time), Math.max(0, time - Date.now()));
    return () => clearTimeout(timer);
  }, [time]);
  return time > past;
}

const OUTCOME = {
  COMPLETE: ['success', 'The package is complete', 'Everything you approved is included.'],
  PARTIAL: [
    'warning',
    'The package is partial',
    'Some of what you selected is missing. The package says so on its first page.',
  ],
  FAILED: ['error', 'No work item could be included', 'The reasons are listed below.'],
} as const;

function Result({
  status,
  job,
  onNew,
}: {
  status: Extract<ReturnType<typeof useExport>['status'], { step: 'ready' }>;
  job: ReturnType<typeof useExport>;
  onNew: () => void;
}) {
  const { pkg, retryable, checking, saved, error } = status;
  const [tone, title, text] = OUTCOME[pkg.state];
  const groups = useMemo(() => groupByReason(pkg.ledger), [pkg]);
  const { counts } = pkg;
  const many = pkg.parts.length > 1;
  const busy = checking !== null;
  // Not really disabled, which would take the focus away from the button just used.
  const button = (target: Download) => ({
    'aria-busy': checking === target,
    'aria-disabled': busy,
    onClick: () => void job.download(target),
  });

  return (
    <>
      <Heading>{title}</Heading>
      <Message tone={tone}>
        <p>{text}</p>
      </Message>
      <p>
        {count(counts.issuesIncluded, 'work item')}, {count(counts.commentsIncluded, 'comment')} and{' '}
        {count(counts.filesIncluded, 'file')} ({bytes(counts.bytes)}).
      </p>

      {error && <ErrorMessage error={error} title="The download did not start" />}
      <p role="status" className={busy ? 'loading' : 'visually-hidden'}>
        {busy && <span className="spinner" aria-hidden="true" />}
        {busy && 'Checking that you can still share everything in this package'}
        {!busy && saved.length > 0 && 'Download started'}
      </p>
      {pkg.state !== 'FAILED' && (
        <section aria-labelledby="downloads">
          <h2 id="downloads">Download</h2>
          <p>
            {many &&
              `Send all ${pkg.parts.length} files. Recipients extract them into one folder. `}
            Evidlix checks your access, your plan and the site rules before every download.
          </p>
          <ul className="downloads">
            {pkg.parts.map((part, index) => (
              <li key={part.name}>
                <Button variant="primary" {...button(index)}>
                  {many ? `Download part ${index + 1} of ${pkg.parts.length}` : 'Download package'}
                </Button>
                <span className="hint">
                  {part.name}, {bytes(part.blob.size)}
                  {saved.includes(index) && ' (downloaded)'}
                </span>
              </li>
            ))}
          </ul>
          <p>Manifest checksum (SHA-256)</p>
          <p className="code checksum">{pkg.manifestSha256}</p>
          <p className="hint">
            Send this checksum separately, for example by email, so the recipient can confirm that
            the package is the one you made.
          </p>
        </section>
      )}

      {groups.length > 0 && (
        <section aria-labelledby="omitted">
          <h2 id="omitted">Not included</h2>
          <ul className="reasons">
            {groups.map(({ type, reason, status, count: amount }) => (
              <li key={`${type}-${reason}`}>
                <span>
                  {REASONS[reason]}
                  {status === 'FAILED' && <span className="tag error">Failed</span>}
                </span>
                <span className="nowrap">{count(amount, NOUNS[type][0], NOUNS[type][1])}</span>
              </li>
            ))}
          </ul>
          {pkg.state !== 'FAILED' && (
            <>
              {' '}
              <p>
                <Button {...button('report')}>Download the internal report</Button>
              </p>
              <p className="hint">
                It names every item that was left out. Keep it in your team: it is not part of the
                package.
              </p>
            </>
          )}
        </section>
      )}
      <div className="actions">
        {retryable && (
          <Button disabled={busy} onClick={() => void job.resume()}>
            Retry failed items
          </Button>
        )}
        <Button onClick={onNew}>New handover</Button>
      </div>
    </>
  );
}
