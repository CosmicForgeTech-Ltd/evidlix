import { useEffect, useRef, useState } from 'react';
import type { EvidlixError } from '../../../../../src/shared/errors';
import { EvidlixError as Failure } from '../../../../../src/shared/errors';
import type { Bootstrap, ContentSelection, Preset } from '../../../../../src/shared/types';
import { asError, call, createJira, type Launch } from '../../adapter/bridge';
import type { JiraField, Preview } from '../../domain/model';
import { loadPreview } from '../../jobs/preview';
import { Button, Dialog, ErrorMessage, TextField } from '../components';
import { applyPreset, contentOf, newDraft, savedScopeOf, scopeOf, type Draft } from '../draft';
import { useExport } from '../useExport';
import { ContentStep } from './ContentStep';
import { ExportStep } from './ExportStep';
import { ReviewStep } from './ReviewStep';
import { ScopeStep } from './ScopeStep';

const STEPS = ['Work items', 'Content', 'Review', 'Package'];
const NONE: ReadonlySet<string> = new Set();

export function Wizard({
  launch,
  boot,
  presets,
  onPresetSaved,
}: {
  launch: Launch;
  boot: Bootstrap;
  presets: readonly Preset[];
  onPresetSaved: (preset: Preset) => void;
}) {
  const { limits } = boot.entitlement;
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<Draft>(() => newDraft(launch, boot));
  const [error, setError] = useState<EvidlixError | null>(null);
  const [loading, setLoading] = useState(false);
  const [fields, setFields] = useState<JiraField[] | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [content, setContent] = useState<ContentSelection | null>(null);
  const [excluded, setExcluded] = useState({ issues: NONE, files: NONE });
  const [pendingPreset, setPendingPreset] = useState<Preset | null>(null);
  const [savingPreset, setSavingPreset] = useState(false);
  const loader = useRef<AbortController | null>(null);
  const job = useExport();

  useEffect(() => () => loader.current?.abort(), []);

  const change = (part: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...part }));
    setError(null);
  };
  const go = (next: number) => {
    setError(null);
    setStep(next);
  };

  const findItems = async () => {
    loader.current?.abort();
    const controller = new AbortController();
    loader.current = controller;
    setError(null);
    setLoading(true);
    try {
      const scope = scopeOf(draft);
      const jira = createJira();
      const [found, known] = await Promise.all([
        loadPreview(jira, scope, limits, controller.signal),
        fields ?? jira.listFields(controller.signal),
      ]);
      if (found.issues.length === 0) {
        throw new Failure('VALIDATION_FAILED', 'No work items match, or you cannot see them.', {
          field: 'scope',
        });
      }
      setPreview(found);
      setFields(known);
      setExcluded({ issues: NONE, files: NONE });
      if (pendingPreset) {
        // Fields can only be matched once Jira has said which ones exist.
        const usable = new Set(
          known.map((field) => field.id).filter((id) => !boot.policy.blockedFieldIds.includes(id)),
        );
        setDraft((current) => ({
          ...applyPreset(current, pendingPreset, usable, limits.maxFileBytes),
          scopeType: current.scopeType,
          filter: current.filter,
          jql: current.jql,
          keys: current.keys,
        }));
        setPendingPreset(null);
      }
      go(1);
    } catch (reason) {
      if (controller.signal.aborted) return;
      const failure = asError(reason);
      // Jira's own explanation of a bad query belongs next to the query.
      setError(
        failure.code === 'VALIDATION_FAILED' && !failure.field
          ? new Failure(failure.code, failure.message, { field: 'scope' })
          : failure,
      );
    } finally {
      if (loader.current === controller) setLoading(false);
    }
  };

  const review = () => {
    try {
      setContent(contentOf(draft, limits.maxFileBytes));
      go(2);
    } catch (reason) {
      setError(asError(reason));
    }
  };

  const startExport = () => {
    if (!preview || !content || !fields) return;
    const handover = {
      title: draft.handover.title.trim(),
      recipient: draft.handover.recipient.trim(),
      preparedBy: draft.handover.preparedBy.trim(),
      note: draft.handover.note.trim(),
    };
    if (!handover.title) {
      setError(new Failure('VALIDATION_FAILED', 'Enter a title.', { field: 'title' }));
      return;
    }
    go(3);
    void job.start({
      appVersion: boot.appVersion,
      scopeType: draft.scopeType,
      handover,
      content,
      restricted: {
        comments: draft.restricted.comments && content.includeComments,
        attachments: draft.restricted.attachments && content.includeAttachments,
        issues: draft.restricted.issues,
      },
      fields: fields.filter((field) => content.fields.includes(field.id)),
      preview,
      excludedIssueIds: excluded.issues,
      excludedFileIds: excluded.files,
    });
  };

  const startOver = () => {
    void job.reset();
    setDraft(newDraft({ ...launch, jql: '', issueKeys: [] }, boot));
    setPreview(null);
    setContent(null);
    go(0);
  };

  return (
    <div className="wizard">
      <ol className="steps" aria-label="Progress">
        {STEPS.map((label, index) => (
          <li
            key={label}
            aria-current={index === step ? 'step' : undefined}
            className={index < step ? 'done' : undefined}
          >
            {label}
            {index < step && <span className="visually-hidden"> (done)</span>}
          </li>
        ))}
      </ol>
      {step === 0 && (
        <ScopeStep
          draft={draft}
          presets={presets}
          error={error}
          busy={loading}
          onChange={change}
          onPreset={(preset) => {
            setPendingPreset(preset);
            change(applyPreset(draft, preset, new Set(preset.content.fields), limits.maxFileBytes));
          }}
          onNext={() => void findItems()}
        />
      )}
      {step === 1 && preview && fields && (
        <ContentStep
          draft={draft}
          fields={fields}
          preview={preview}
          policy={boot.policy}
          error={error}
          onChange={change}
          onBack={() => go(0)}
          onNext={review}
        />
      )}
      {step === 2 && preview && content && (
        <ReviewStep
          draft={draft}
          content={content}
          preview={preview}
          limits={limits}
          excludedIssues={excluded.issues}
          excludedFiles={excluded.files}
          error={error}
          onChange={change}
          onExclude={(issues, files) => setExcluded({ issues, files })}
          onSavePreset={() => setSavingPreset(true)}
          onBack={() => go(1)}
          onExport={startExport}
        />
      )}
      {step === 3 && (
        <ExportStep
          job={job}
          onBack={() => {
            void job.reset();
            go(2);
          }}
          onNew={startOver}
        />
      )}
      {savingPreset && content && (
        <SavePreset
          draft={draft}
          content={content}
          onClose={() => setSavingPreset(false)}
          onSaved={(preset) => {
            setSavingPreset(false);
            onPresetSaved(preset);
          }}
        />
      )}
    </div>
  );
}

function SavePreset({
  draft,
  content,
  onClose,
  onSaved,
}: {
  draft: Draft;
  content: ContentSelection;
  onClose: () => void;
  onSaved: (preset: Preset) => void;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<EvidlixError | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await call('savePreset', { name, scope: savedScopeOf(draft), content }));
    } catch (reason) {
      setError(asError(reason));
      setBusy(false);
    }
  };
  return (
    <Dialog title="Save as preset" onClose={onClose}>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <p>
          Saves your fields and file rules
          {draft.scopeType === 'keys'
            ? '. The list of keys is not saved.'
            : ' and the filter or query.'}{' '}
          Approval for restricted content is never saved.
        </p>
        {error && error.field !== 'name' && (
          <ErrorMessage error={error} title="The preset was not saved" />
        )}
        <TextField
          label="Preset name"
          required
          maxLength={80}
          value={name}
          error={error?.field === 'name' ? error.message : undefined}
          onChange={(event) => setName(event.target.value)}
        />
        <div className="actions">
          <Button type="submit" variant="primary" busy={busy}>
            Save preset
          </Button>
          <Button onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Dialog>
  );
}
