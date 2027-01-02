import { useEffect, useState } from 'react';
import type { EvidlixError } from '../../../../src/shared/errors';
import type { Bootstrap, Preset } from '../../../../src/shared/types';
import { asError, call, launch as readLaunch, type Launch } from '../adapter/bridge';
import { Button, ErrorMessage, Loading, Message } from './components';
import { Help } from './pages/Help';
import { History, Presets } from './pages/Library';
import { AdminPage, PlanAndData } from './pages/Settings';
import { Wizard } from './pages/Wizard';

const VIEWS = [
  ['new', 'New handover'],
  ['history', 'History'],
  ['presets', 'Presets'],
  ['plan', 'Plan and data'],
  ['help', 'Help'],
] as const;
type View = (typeof VIEWS)[number][0];

export function App() {
  const [ready, setReady] = useState<{ boot: Bootstrap; launch: Launch } | null>(null);
  const [error, setError] = useState<EvidlixError | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    Promise.all([call('getBootstrap'), readLaunch()]).then(
      ([boot, launch]) => active && setReady({ boot, launch }),
      (reason: unknown) => active && setError(asError(reason)),
    );
    return () => {
      active = false;
    };
  }, [attempt]);

  const restart = () => {
    setReady(null);
    setError(null);
    setAttempt(attempt + 1);
  };

  if (error) {
    return (
      <main>
        <ErrorMessage error={error} title="Evidlix could not start" />
        <Button onClick={restart}>Try again</Button>
      </main>
    );
  }
  if (!ready) {
    return (
      <main>
        <Loading label="Loading Evidlix" />
      </main>
    );
  }
  return ready.launch.admin ? (
    <AdminPage boot={ready.boot} onPurged={restart} />
  ) : (
    <Main {...ready} />
  );
}

function Main({ boot, launch }: { boot: Bootstrap; launch: Launch }) {
  const [view, setView] = useState<View>('new');
  const [presets, setPresets] = useState<Preset[] | null>(null);
  /** Changes when the user's data is deleted, which also ends a running export. */
  const [generation, setGeneration] = useState(0);
  const [error, setError] = useState<EvidlixError | null>(null);
  const { entitlement } = boot;

  useEffect(() => {
    let active = true;
    call('listPresets').then(
      (found) => active && setPresets(found),
      (reason: unknown) => active && setError(asError(reason)),
    );
    return () => {
      active = false;
    };
  }, []);

  return (
    <>
      <nav className="tabs" aria-label="Evidlix">
        {VIEWS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-current={view === id ? 'page' : undefined}
            onClick={() => setView(id)}
          >
            {label}
          </button>
        ))}
      </nav>
      <main>
        {!entitlement.full && view === 'new' && (
          <Message
            title={
              entitlement.state === 'expired'
                ? 'Your subscription has ended'
                : 'You are using Evidlix without a subscription'
            }
          >
            <p>
              Handovers are limited to {entitlement.limits.maxIssues} work items and{' '}
              {entitlement.limits.maxFiles} files. A site administrator can subscribe in the Jira
              app settings.
            </p>
          </Message>
        )}
        {/* Stays mounted so a running export survives a look at another view. */}
        <div hidden={view !== 'new'}>
          <Wizard
            key={generation}
            launch={launch}
            boot={boot}
            presets={presets ?? []}
            onPresetSaved={(preset) =>
              setPresets((current) =>
                [...(current ?? []), preset].sort((a, b) => a.name.localeCompare(b.name)),
              )
            }
          />
        </div>
        {view === 'history' && <History />}
        {view === 'presets' && (
          <Presets
            presets={presets}
            error={error}
            onDeleted={(id) =>
              setPresets((current) => current?.filter((preset) => preset.id !== id) ?? null)
            }
          />
        )}
        {view === 'plan' && (
          <PlanAndData
            boot={boot}
            onDataDeleted={() => {
              setPresets([]);
              setGeneration(generation + 1);
            }}
          />
        )}
        {view === 'help' && <Help limits={entitlement.limits} version={boot.appVersion} />}
      </main>
    </>
  );
}
