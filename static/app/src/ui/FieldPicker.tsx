import { useId, useState } from 'react';
import type { JiraField } from '../domain/model';
import { Button, Checkbox, count, TextField } from './components';

const SUGGESTED = ['summary', 'description', 'status', 'issuetype', 'priority', 'created'];

export function FieldPicker({
  legend,
  fields,
  selected,
  blocked = [],
  suggestions = false,
  onChange,
}: {
  legend: string;
  fields: readonly JiraField[];
  selected: readonly string[];
  blocked?: readonly string[];
  suggestions?: boolean;
  onChange: (ids: string[]) => void;
}) {
  const [query, setQuery] = useState('');
  const id = useId();
  const chosen = new Set(selected);
  const matches = fields.filter((field) => field.name.toLowerCase().includes(query.toLowerCase()));
  // Keep the order of Jira's list, which is also the order of the output.
  const update = (next: Set<string>) =>
    onChange(fields.filter((field) => next.has(field.id)).map((field) => field.id));
  const toggle = (fieldId: string) => {
    const next = new Set(chosen);
    if (!next.delete(fieldId)) next.add(fieldId);
    update(next);
  };
  const available = SUGGESTED.filter(
    (fieldId) => fields.some((field) => field.id === fieldId) && !blocked.includes(fieldId),
  );

  return (
    <fieldset className="picker">
      <legend>{legend}</legend>
      <div className="row between">
        <p aria-live="polite">{count(chosen.size, 'field')} selected</p>
        <div className="row">
          {suggestions && (
            <Button onClick={() => update(new Set([...chosen, ...available]))}>
              Add common fields
            </Button>
          )}
          {chosen.size > 0 && (
            <Button variant="subtle" onClick={() => onChange([])}>
              Clear
            </Button>
          )}
        </div>
      </div>
      <TextField
        label="Find a field"
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="options" role="group" aria-labelledby={`${id}-list`} tabIndex={0}>
        <span id={`${id}-list`} className="visually-hidden">
          {legend}
        </span>
        {matches.map((field) => {
          const isBlocked = blocked.includes(field.id);
          const same = fields.some((other) => other.id !== field.id && other.name === field.name);
          const notes = [
            isBlocked && 'Blocked by your administrator',
            field.containsPeople && 'Contains names of people',
            same && field.id,
          ].filter(Boolean);
          return (
            <Checkbox
              key={field.id}
              label={field.name}
              hint={notes.join('. ') || undefined}
              checked={chosen.has(field.id)}
              disabled={isBlocked}
              onChange={() => toggle(field.id)}
            />
          );
        })}
        {matches.length === 0 && <p className="hint">No field matches “{query}”.</p>}
      </div>
    </fieldset>
  );
}
