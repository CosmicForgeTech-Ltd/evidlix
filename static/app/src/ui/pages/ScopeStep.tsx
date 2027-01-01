import { useEffect, useId, useState } from 'react';
import type { EvidlixError } from '../../../../../src/shared/errors';
import type { Preset } from '../../../../../src/shared/types';
import { asError, createJira } from '../../adapter/bridge';
import { Button, ErrorMessage, Heading, Loading, TextField } from '../components';
import type { Draft } from '../draft';

const TYPES = [
  ['filter', 'Saved filter'],
  ['jql', 'JQL query'],
  ['keys', 'Work item keys'],
] as const;

export function ScopeStep({
  draft,
  presets,
  error,
  busy,
  onChange,
  onPreset,
  onNext,
}: {
  draft: Draft;
  presets: readonly Preset[];
  error: EvidlixError | null;
  busy: boolean;
  onChange: (change: Partial<Draft>) => void;
  onPreset: (preset: Preset) => void;
  onNext: () => void;
}) {
  const id = useId();
  const fieldError = error?.field === 'scope' ? error.message : undefined;
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onNext();
      }}
    >
      <Heading>Choose work items</Heading>
      {error && !fieldError && (
        <ErrorMessage error={error} title="Work items could not be loaded" />
      )}
      {presets.length > 0 && (
        <div className="field">
          <label htmlFor={`${id}-preset`}>Start from a preset</label>
          <select
            id={`${id}-preset`}
            value=""
            onChange={(event) => {
              const preset = presets.find((item) => item.id === event.target.value);
              if (preset) onPreset(preset);
            }}
          >
            <option value="">Choose a preset</option>
            {presets.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <fieldset>
        <legend>Find work items by</legend>
        <div className="segments">
          {TYPES.map(([value, label]) => (
            <label key={value}>
              <input
                type="radio"
                name={`${id}-type`}
                value={value}
                checked={draft.scopeType === value}
                onChange={() => onChange({ scopeType: value })}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {draft.scopeType === 'filter' && (
        <FilterPicker
          selected={draft.filter}
          error={fieldError}
          onSelect={(filter) => onChange({ filter })}
        />
      )}
      {draft.scopeType === 'jql' && (
        <TextField
          label="JQL"
          multiline
          value={draft.jql}
          error={fieldError}
          maxLength={8000}
          spellCheck={false}
          placeholder='project = DEMO AND fixVersion = "2.0"'
          hint="The query must name a project, filter or other restriction."
          onChange={(event) => onChange({ jql: event.target.value })}
        />
      )}
      {draft.scopeType === 'keys' && (
        <TextField
          label="Keys"
          multiline
          value={draft.keys}
          error={fieldError}
          spellCheck={false}
          placeholder="DEMO-1, DEMO-2"
          hint="Separate keys with commas, spaces or new lines."
          onChange={(event) => onChange({ keys: event.target.value })}
        />
      )}
      <div className="actions">
        <Button type="submit" variant="primary" busy={busy}>
          {busy ? 'Finding work items' : 'Find work items'}
        </Button>
      </div>
    </form>
  );
}

type Filter = { id: string; name: string; jql: string };

function FilterPicker({
  selected,
  error,
  onSelect,
}: {
  selected: { id: string; name: string } | null;
  error?: string;
  onSelect: (filter: { id: string; name: string }) => void;
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Filter[] | null>(null);
  const [failure, setFailure] = useState<EvidlixError | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(
      () => {
        createJira()
          .searchFilters(query.trim(), controller.signal)
          .then((found) => {
            setFilters(found);
            setFailure(null);
          })
          .catch((reason: unknown) => {
            if (!controller.signal.aborted) setFailure(asError(reason));
          });
      },
      query ? 250 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const shown: Pick<Filter, 'id' | 'name'>[] =
    selected && filters && !filters.some((filter) => filter.id === selected.id)
      ? [selected, ...filters]
      : (filters ?? []);

  return (
    <fieldset className="picker" aria-describedby={error ? `${id}-error` : undefined}>
      <legend className="visually-hidden">Filter</legend>
      <TextField
        label="Find a filter"
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {failure && <ErrorMessage error={failure} title="Filters could not be loaded" />}
      {!filters && !failure && <Loading label="Loading filters" />}
      {filters && (
        <div className="options" role="group" aria-label="Filters" tabIndex={0}>
          {shown.map((filter) => (
            <div className="check" key={filter.id}>
              <input
                type="radio"
                id={`${id}-${filter.id}`}
                name={`${id}-filter`}
                checked={selected?.id === filter.id}
                onChange={() => onSelect({ id: filter.id, name: filter.name })}
              />
              <div>
                <label htmlFor={`${id}-${filter.id}`}>{filter.name}</label>
                {'jql' in filter && <p className="hint code">{String(filter.jql)}</p>}
              </div>
            </div>
          ))}
          {shown.length === 0 && (
            <p className="hint">
              {query
                ? `No filter matches “${query}”.`
                : 'You have no saved filters. Use a JQL query instead.'}
            </p>
          )}
        </div>
      )}
      {error && (
        <p className="field-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}
