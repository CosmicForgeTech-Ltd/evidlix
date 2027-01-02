import { useEffect, useState } from 'react';
import type { EvidlixError } from '../../../../../src/shared/errors';
import type {
  Bootstrap,
  Entitlement,
  PurgeResult,
  RunState,
  UsageReport,
} from '../../../../../src/shared/types';
import { asError, call, createJira } from '../../adapter/bridge';
import type { JiraField } from '../../domain/model';
import { bytes } from '../../export/documents';
import {
  Button,
  Checkbox,
  count,
  Dialog,
  ErrorMessage,
  Heading,
  Loading,
  Message,
  number,
  TextField,
  when,
} from '../components';
import { FieldPicker } from '../FieldPicker';

const PLAN: Record<Entitlement['state'], string> = {
  active: 'Subscription active',
  evaluation: 'Free trial',
  expired: 'Subscription ended',
  unlicensed: 'No subscription',
  development: 'Development installation',
};

/** Purges run in bounded steps, so keep asking until nothing is left. */
async function drain(step: () => Promise<PurgeResult>): Promise<void> {
  for (let i = 0; i < 50; i += 1) {
    if ((await step()).done) return;
  }
  throw new Error('not finished');
}

export function PlanAndData({
  boot,
  onDataDeleted,
}: {
  boot: Bootstrap;
  onDataDeleted: () => void;
}) {
  const { entitlement, policy } = boot;
  const { limits } = entitlement;
  const end =
    entitlement.state === 'evaluation' ? entitlement.trialEndDate : entitlement.subscriptionEndDate;
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<EvidlixError | null>(null);

  const erase = async () => {
    setBusy(true);
    setError(null);
    try {
      await drain(() => call('deleteMyData'));
      setDone(true);
      setAsking(false);
      onDataDeleted();
    } catch (reason) {
      setError(asError(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Heading>Plan and data</Heading>
      <section>
        <h2>{PLAN[entitlement.state]}</h2>
        {end && (
          <p>
            {entitlement.state === 'expired' ? 'Ended' : 'Renews or ends'} {when(end)}.
          </p>
        )}
        <dl className="facts">
          <dt>Work items per handover</dt>
          <dd>{number(limits.maxIssues)}</dd>
          <dt>Files per handover</dt>
          <dd>
            {number(limits.maxFiles)}, up to {bytes(limits.maxTotalBytes)} in total
          </dd>
          <dt>Largest file</dt>
          <dd>{bytes(limits.maxFileBytes)}</dd>
        </dl>
        <p className="hint">
          Atlassian handles billing. A site administrator can start, change or cancel the
          subscription from the Jira app settings.
        </p>
      </section>
      <section>
        <h2>What Evidlix stores</h2>
        <p>
          Your presets, and for each export its title, totals, settings, checksums and download
          times. Exports are kept for up to {policy.historyRetentionDays} days after their last
          change and presets for a year after you last saved them. They stay in Atlassian’s storage
          for this site.
        </p>
        <p>
          Work items, comments, files and packages exist only in your browser. Evidlix sends nothing
          to CosmicForge or anyone else. Atlassian can keep deleted data in backups for a limited
          time.
        </p>
        {done && <Message tone="success" title="Your presets and history were deleted" alert />}
        <Button onClick={() => setAsking(true)}>Delete my presets and history</Button>
      </section>
      {asking && (
        <Dialog title="Delete your presets and history?" onClose={() => setAsking(false)}>
          <p>
            This cannot be undone. An export that is still open ends, and review codes stop working.
            Packages you already downloaded are not affected.
          </p>
          {error && <ErrorMessage error={error} title="Not everything was deleted" />}
          <div className="actions">
            <Button variant="danger" busy={busy} onClick={() => void erase()}>
              Delete my data
            </Button>
            <Button onClick={() => setAsking(false)}>Cancel</Button>
          </div>
        </Dialog>
      )}
    </>
  );
}

const MB = 1024 * 1024;

export function AdminPage({ boot, onPurged }: { boot: Bootstrap; onPurged: () => void }) {
  const [policy, setPolicy] = useState(boot.policy);
  const [form, setForm] = useState({
    maxIssues: String(boot.policy.maxIssues),
    maxFileMb: String(Math.round(boot.policy.maxFileBytes / MB)),
    days: String(boot.policy.historyRetentionDays),
  });
  const [fields, setFields] = useState<JiraField[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<EvidlixError | null>(null);
  const [fieldsError, setFieldsError] = useState<EvidlixError | null>(null);
  const [purging, setPurging] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    createJira()
      .listFields(controller.signal)
      .then(setFields)
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setFieldsError(asError(reason));
      });
    return () => controller.abort();
  }, []);

  const edit = (change: Partial<typeof form>) => {
    setForm({ ...form, ...change });
    setSaved(false);
  };
  const problem = (name: string) => (error?.field === name ? error.message : undefined);

  const save = async () => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const next = await call('savePolicy', {
        version: policy.version,
        allowRestricted: policy.allowRestricted,
        blockedFieldIds: policy.blockedFieldIds,
        maxIssues: Number(form.maxIssues),
        maxFileBytes: Math.round(Number(form.maxFileMb) * MB),
        historyRetentionDays: Number(form.days),
      });
      setPolicy(next);
      setSaved(true);
    } catch (reason) {
      setError(asError(reason));
    } finally {
      setBusy(false);
    }
  };

  const inline = ['maxIssues', 'maxFileBytes', 'historyRetentionDays'];
  return (
    <main>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Heading>Export rules for this site</Heading>
        <p className="lead">
          These rules apply to everyone. People can only ever export what Jira already lets them
          see.
        </p>
        {error && !inline.includes(error.field ?? '') && (
          <ErrorMessage error={error} title="The rules were not saved" />
        )}
        <fieldset>
          <legend>Restricted content</legend>
          <Checkbox
            label="Let people include restricted content after confirming it"
            hint="Covers restricted comments, internal service comments, their files, and work items with a security level. When this is off, they are always left out."
            checked={policy.allowRestricted}
            onChange={(event) => {
              setPolicy({ ...policy, allowRestricted: event.target.checked });
              setSaved(false);
            }}
          />
        </fieldset>
        {fieldsError && <ErrorMessage error={fieldsError} title="Fields could not be loaded" />}
        {!fields && !fieldsError && <Loading label="Loading fields" />}
        {fields && (
          <FieldPicker
            legend="Fields nobody can export"
            fields={fields}
            selected={policy.blockedFieldIds}
            onChange={(blockedFieldIds) => {
              setPolicy({ ...policy, blockedFieldIds });
              setSaved(false);
            }}
          />
        )}
        <fieldset>
          <legend>Limits</legend>
          <div className="columns">
            <TextField
              label="Work items per handover"
              type="number"
              min={1}
              value={form.maxIssues}
              error={problem('maxIssues')}
              onChange={(event) => edit({ maxIssues: event.target.value })}
            />
            <TextField
              label="Largest file (MB)"
              type="number"
              min={1}
              value={form.maxFileMb}
              error={problem('maxFileBytes') && 'Enter a size from 1 to 50 MB.'}
              onChange={(event) => edit({ maxFileMb: event.target.value })}
            />
            <TextField
              label="Keep history for (days)"
              type="number"
              min={1}
              value={form.days}
              error={problem('historyRetentionDays')}
              onChange={(event) => edit({ days: event.target.value })}
            />
          </div>
        </fieldset>
        {saved && <Message tone="success" title="Rules saved" alert />}
        <div className="actions">
          <Button type="submit" variant="primary" busy={busy}>
            Save rules
          </Button>
        </div>
      </form>
      <Usage />
      <section>
        <h2>Delete all Evidlix data</h2>
        <p>
          Removes these rules and everyone’s presets, history and review codes from this site, and
          ends exports that are still open. After you uninstall the app, Atlassian deletes its data
          when its own retention period ends.
        </p>
        <Button onClick={() => setPurging(true)}>Delete all data</Button>
      </section>
      {purging && <PurgeDialog onClose={() => setPurging(false)} onPurged={onPurged} />}
    </main>
  );
}

const STATE_LABELS: [RunState, string][] = [
  ['COMPLETE', 'Complete'],
  ['PARTIAL', 'Partial'],
  ['FAILED', 'Failed'],
  ['INVALIDATED', 'Withdrawn'],
  ['CANCELLED', 'Stopped'],
  ['EXPIRED', 'Not finished'],
  ['PAUSED', 'Paused'],
  ['RUNNING', 'In progress'],
];

/** What administrators need to judge load and trouble, without naming anybody. */
function Usage() {
  const [report, setReport] = useState<UsageReport | null>(null);
  const [error, setError] = useState<EvidlixError | null>(null);
  useEffect(() => {
    let active = true;
    call('getUsage').then(
      (found) => active && setReport(found),
      (reason: unknown) => active && setError(asError(reason)),
    );
    return () => {
      active = false;
    };
  }, []);
  const { throttled = 0, retries = 0, outages = 0 } = report?.diagnostics ?? {};
  return (
    <section>
      <h2>Use on this site</h2>
      {error && <ErrorMessage error={error} title="Usage could not be loaded" />}
      {!report && !error && <Loading label="Loading usage" />}
      {report?.runs === 0 && <p className="empty">Nobody has exported anything yet.</p>}
      {report && report.runs > 0 && (
        <>
          <dl className="facts">
            <dt>Exports</dt>
            <dd>
              {number(report.runs)}
              {report.truncated && ' or more'}
              {report.from && ` since ${when(report.from)}`}
            </dd>
            <dt>Results</dt>
            <dd>
              {STATE_LABELS.filter(([state]) => report.byState[state])
                .map(([state, label]) => `${label}: ${number(report.byState[state] ?? 0)}`)
                .join(', ')}
            </dd>
            <dt>Packages made</dt>
            <dd>
              {number(report.packages)}, downloaded {count(report.downloads, 'time')}
            </dd>
            <dt>Files exported</dt>
            <dd>{bytes(report.bytes)}</dd>
            <dt>Jira asked to slow down</dt>
            <dd>{count(throttled, 'time')}</dd>
            <dt>Requests repeated</dt>
            <dd>{number(retries)}</dd>
            <dt>Jira did not respond</dt>
            <dd>{count(outages, 'time')}</dd>
            <dt>Saved presets</dt>
            <dd>{number(report.presets)}</dd>
          </dl>
          <p className="hint">
            Covers the last {count(report.retentionDays, 'day')}. People are not shown, only totals.
          </p>
        </>
      )}
    </section>
  );
}

function PurgeDialog({ onClose, onPurged }: { onClose: () => void; onPurged: () => void }) {
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<EvidlixError | null>(null);
  const purge = async () => {
    setBusy(true);
    setError(null);
    try {
      await drain(() => call('purgeSiteData', { confirm }));
      setDone(true);
    } catch (reason) {
      setError(asError(reason));
    } finally {
      setBusy(false);
    }
  };
  if (done) {
    return (
      <Dialog title="All Evidlix data was deleted" onClose={onPurged}>
        <div className="actions">
          <Button variant="primary" onClick={onPurged}>
            Close
          </Button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title="Delete all Evidlix data?" onClose={onClose}>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void purge();
        }}
      >
        <p>This affects every user of this site and cannot be undone.</p>
        {error && error.field !== 'confirm' && (
          <ErrorMessage error={error} title="Not everything was deleted" />
        )}
        <TextField
          label="Type DELETE to confirm"
          value={confirm}
          autoComplete="off"
          error={error?.field === 'confirm' ? error.message : undefined}
          onChange={(event) => setConfirm(event.target.value)}
        />
        <div className="actions">
          <Button type="submit" variant="danger" busy={busy}>
            Delete all data
          </Button>
          <Button onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Dialog>
  );
}
