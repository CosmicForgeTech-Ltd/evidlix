import type { EvidlixError } from '../../../../../src/shared/errors';
import type { SitePolicy } from '../../../../../src/shared/types';
import type { JiraField, Preview } from '../../domain/model';
import { Button, Checkbox, count, ErrorMessage, Heading, Message, TextField } from '../components';
import type { Draft } from '../draft';
import { FieldPicker } from '../FieldPicker';

export function ContentStep({
  draft,
  fields,
  preview,
  policy,
  error,
  onChange,
  onBack,
  onNext,
}: {
  draft: Draft;
  fields: readonly JiraField[];
  preview: Preview;
  policy: SitePolicy;
  error: EvidlixError | null;
  onChange: (change: Partial<Draft>) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const { restricted } = draft;
  const fieldError = (name: string) => (error?.field === name ? error.message : undefined);
  const secured = preview.issues.filter((issue) => issue.secured).length;

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onNext();
      }}
    >
      <Heading>Choose what to include</Heading>
      <p className="lead">
        {count(preview.issues.length, 'work item')} found. Only what you select here leaves Jira.
      </p>
      <ScopeNotices preview={preview} />
      {error && !error.field && <ErrorMessage error={error} title="Check your selection" />}

      <FieldPicker
        legend="Fields"
        fields={fields}
        selected={draft.fields}
        blocked={policy.blockedFieldIds}
        suggestions
        onChange={(ids) => onChange({ fields: ids })}
      />

      <fieldset>
        <legend>Comments and files</legend>
        <Checkbox
          label="Comments"
          hint="Includes authors’ names. Restricted and internal comments are left out."
          checked={draft.includeComments}
          onChange={(event) => onChange({ includeComments: event.target.checked })}
        />
        <Checkbox
          label="Attached files"
          hint="Files that belong to restricted or internal comments are left out."
          checked={draft.includeAttachments}
          onChange={(event) => onChange({ includeAttachments: event.target.checked })}
        />
        {draft.includeAttachments && (
          <div className="nested columns">
            <TextField
              label="File types"
              value={draft.fileTypes}
              error={fieldError('fileTypes')}
              placeholder="pdf, docx, png"
              hint="Leave empty to allow every type."
              onChange={(event) => onChange({ fileTypes: event.target.value })}
            />
            <TextField
              label="Maximum size per file (MB)"
              type="number"
              min={1}
              inputMode="numeric"
              value={draft.maxFileMb}
              error={fieldError('maxFileMb')}
              onChange={(event) => onChange({ maxFileMb: event.target.value })}
            />
          </div>
        )}
      </fieldset>

      {policy.allowRestricted ? (
        <fieldset>
          <legend>Restricted content</legend>
          <p className="hint">
            Select these only if the recipient may see content that is limited inside Jira. The
            choice applies to this handover and is recorded in it.
          </p>
          <Checkbox
            label="Include restricted and internal comments"
            checked={restricted.comments}
            disabled={!draft.includeComments}
            onChange={(event) =>
              onChange({ restricted: { ...restricted, comments: event.target.checked } })
            }
          />
          <Checkbox
            label="Include files from those comments"
            checked={restricted.attachments}
            disabled={!draft.includeAttachments}
            onChange={(event) =>
              onChange({ restricted: { ...restricted, attachments: event.target.checked } })
            }
          />
          <Checkbox
            label="Include work items with a security level"
            hint={secured > 0 ? `${count(secured, 'work item')} in this selection.` : undefined}
            checked={restricted.issues}
            onChange={(event) =>
              onChange({ restricted: { ...restricted, issues: event.target.checked } })
            }
          />
        </fieldset>
      ) : (
        secured > 0 && (
          <Message title={`${count(secured, 'work item')} will be left out`}>
            <p>
              A security level protects this content, and your administrator does not allow
              exporting it.
            </p>
          </Message>
        )
      )}

      <div className="actions">
        <Button type="submit" variant="primary">
          Review
        </Button>
        <Button onClick={onBack}>Back</Button>
      </div>
    </form>
  );
}

export function ScopeNotices({ preview }: { preview: Preview }) {
  return (
    <>
      {preview.limitReached && (
        <Message tone="warning" title={`Only the first ${preview.issues.length} are included`}>
          <p>
            {preview.approximateTotal !== null &&
              `About ${count(preview.approximateTotal, 'work item')} matched. `}
            Narrow the selection to include everything. Otherwise the handover is marked as partial.
          </p>
        </Message>
      )}
      {preview.notAccessible.length > 0 && (
        <Message
          tone="warning"
          title={`${count(preview.notAccessible.length, 'work item')} not available`}
        >
          <p>
            Jira did not return these. They do not exist or you cannot see them:{' '}
            {preview.notAccessible.slice(0, 20).join(', ')}
            {preview.notAccessible.length > 20 && ' and more'}. The handover will be marked as
            partial.
          </p>
        </Message>
      )}
      {preview.warnings.map((warning) => (
        <Message key={warning} tone="warning" title="Search may be incomplete">
          <p>{warning}</p>
        </Message>
      ))}
    </>
  );
}
