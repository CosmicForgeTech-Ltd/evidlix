import {
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import type { EvidlixError } from '../../../../src/shared/errors';
import type { RunState } from '../../../../src/shared/types';

type Tone = 'info' | 'warning' | 'error' | 'success';

export function Button({
  variant = 'default',
  busy = false,
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'default' | 'subtle' | 'danger';
  busy?: boolean;
}) {
  return (
    <button
      type="button"
      className={`button ${variant}`}
      disabled={disabled || busy}
      aria-busy={busy}
      {...rest}
    >
      {children}
    </button>
  );
}

export function Message({
  tone = 'info',
  title,
  children,
  alert = false,
}: {
  tone?: Tone;
  title?: string;
  children?: ReactNode;
  alert?: boolean;
}) {
  return (
    <div className={`message ${tone}`} role={alert ? 'alert' : undefined}>
      {title && <p className="message-title">{title}</p>}
      {children && <div>{children}</div>}
    </div>
  );
}

const NEXT_STEP: Partial<Record<EvidlixError['code'], string>> = {
  AUTH_REQUIRED: 'Reload the page after signing in.',
  ENTITLEMENT_REQUIRED: 'A site administrator can manage the subscription.',
};

export function ErrorMessage({ error, title }: { error: EvidlixError; title: string }) {
  return (
    <Message tone="error" title={title} alert>
      <p>
        {error.message} {NEXT_STEP[error.code]}
      </p>
      {error.correlationId && <p className="hint">Reference for support: {error.correlationId}</p>}
    </Message>
  );
}

export function TextField({
  label,
  hint,
  error,
  multiline = false,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> & {
  label: string;
  hint?: string;
  error?: string;
  multiline?: boolean;
  onChange: (event: { target: { value: string } }) => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  // Takes people to the field that needs attention.
  useEffect(() => {
    if (error) input.current?.focus();
  }, [error]);
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ');
  const common = {
    id,
    ref: input,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy || undefined,
  };
  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {rest.required && <span className="hint"> (required)</span>}
      </label>
      {multiline ? (
        <textarea
          {...common}
          rows={4}
          value={rest.value}
          onChange={rest.onChange}
          maxLength={rest.maxLength}
          placeholder={rest.placeholder}
          spellCheck={rest.spellCheck}
        />
      ) : (
        <input {...common} {...rest} />
      )}
      {hint && (
        <p className="hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {error && (
        <p className="field-error" id={`${id}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

export function Checkbox({
  label,
  hint,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode; hint?: ReactNode }) {
  const id = useId();
  return (
    <div className="check">
      <input type="checkbox" id={id} aria-describedby={hint ? `${id}-hint` : undefined} {...rest} />
      <div>
        <label htmlFor={id}>{label}</label>
        {hint && (
          <p className="hint" id={`${id}-hint`}>
            {hint}
          </p>
        )}
      </div>
    </div>
  );
}

const STATES: Record<RunState, [string, string]> = {
  RUNNING: ['In progress', 'info'],
  PAUSED: ['Paused', 'warning'],
  COMPLETE: ['Complete', 'success'],
  PARTIAL: ['Partial', 'warning'],
  FAILED: ['Failed', 'error'],
  CANCELLED: ['Stopped', 'neutral'],
  EXPIRED: ['Not finished', 'neutral'],
  INVALIDATED: ['Withdrawn', 'error'],
};

export function StateTag({ state }: { state: RunState }) {
  const [label, tone] = STATES[state];
  return <span className={`tag state ${tone}`}>{label}</span>;
}

export function Loading({ label }: { label: string }) {
  return (
    <p className="loading" role="status">
      <span className="spinner" aria-hidden="true" />
      {label}
    </p>
  );
}

/** Moves focus to the heading when a view opens, so its start is announced. */
export function Heading({ children, focus = true }: { children: ReactNode; focus?: boolean }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) ref.current?.focus({ preventScroll: false });
  }, [focus]);
  return (
    <h1 ref={ref} tabIndex={-1}>
      {children}
    </h1>
  );
}

export function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      // React may already have removed the dialog, which skips the browser's own restore.
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2 id={id}>{title}</h2>
      {children}
    </dialog>
  );
}

export const number = (value: number) => value.toLocaleString('en');
export const count = (value: number, one: string, many = `${one}s`) =>
  `${number(value)} ${value === 1 ? one : many}`;

export function when(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
