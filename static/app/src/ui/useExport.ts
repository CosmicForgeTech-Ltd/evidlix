import { useCallback, useEffect, useRef, useState } from 'react';
import { EvidlixError } from '../../../../src/shared/errors';
import type { PackageReference, RunPermit } from '../../../../src/shared/types';
import { asError, call, createJira } from '../adapter/bridge';
import type { ExportPlan } from '../domain/model';
import { buildPackage, type HandoverPackage } from '../export/package';
import { createDigester } from '../export/workerDigester';
import { ExportRun, type Progress } from '../jobs/exportRun';

export type ExportStatus =
  | { step: 'idle' }
  | { step: 'running'; progress: Progress | null; throttledUntil: number }
  | { step: 'packing' }
  | {
      step: 'paused';
      error: EvidlixError;
      /** Whether the run began, so it can continue. */
      resumable: boolean;
      /** Whether anything was collected that could be packaged as it is. */
      hasContent: boolean;
    }
  | {
      step: 'ready';
      pkg: HandoverPackage;
      retryable: boolean;
      /** What is being checked for a download right now, if anything. */
      checking: Download | null;
      /** Downloads that were started since this package was made. */
      saved: readonly Download[];
      /** Why the last download did not start. The package itself may still be fine. */
      error: EvidlixError | null;
    }
  /** The package was discarded because it may no longer be handed over. */
  | { step: 'withdrawn'; error: EvidlixError };

/** The number of a part, or the list of what was left out. */
export type Download = number | 'report';

/** Answers that mean "no", as opposed to "ask again later". */
const isRefusal = (error: EvidlixError) =>
  ['FORBIDDEN', 'ENTITLEMENT_REQUIRED', 'LIMIT_REACHED', 'VALIDATION_FAILED'].includes(error.code);

const CHANGED = new EvidlixError(
  'FORBIDDEN',
  'Something in this package was changed, deleted or restricted in Jira, or you lost access to it.',
);

function save(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // The browser needs the address only until it has started to save.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const pausedWith = (run: ExportRun | null, error: EvidlixError): ExportStatus => ({
  step: 'paused',
  error,
  resumable: run !== null,
  hasContent: run?.issues.some((issue) => issue.state === 'done') ?? false,
});

type PlanDraft = Omit<ExportPlan, 'runId' | 'startedAt' | 'limits'>;

/** Owns one export from start to download, including pause, resume and retry. */
export function useExport() {
  const [status, setStatus] = useState<ExportStatus>({ step: 'idle' });
  const run = useRef<ExportRun | null>(null);
  const permit = useRef<RunPermit | null>(null);
  /** Whether the backend knows the current package. Only then can it be downloaded. */
  const registered = useRef(false);
  const digester = useRef<ReturnType<typeof createDigester> | null>(null);
  const controller = useRef<AbortController | null>(null);
  const frame = useRef(0);
  /** Keeps reports to the backend in the order in which things happened. */
  const reports = useRef<Promise<unknown>>(Promise.resolve());

  const busy =
    status.step === 'running' ||
    status.step === 'packing' ||
    (status.step === 'ready' && status.checking !== null);

  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  useEffect(
    () => () => {
      controller.current?.abort();
      digester.current?.dispose();
      digester.current = null;
      cancelAnimationFrame(frame.current);
    },
    [],
  );

  /** Tells the backend about a pause or end. Nothing depends on the answer. */
  const report = useCallback((name: 'pauseRun' | 'cancelRun') => {
    const known = permit.current;
    if (!known) return;
    const { runId, attempt } = known;
    reports.current = reports.current
      .then(() => call(name, { runId, attempt }))
      .catch(() => undefined);
  }, []);

  /** Lets the package go for good: here, and on record. */
  const withdraw = useCallback((error: EvidlixError, pkg?: HandoverPackage) => {
    const known = permit.current;
    if (known && pkg?.manifestSha256) {
      const { runId, attempt } = known;
      const { manifestSha256 } = pkg;
      reports.current = reports.current
        .then(() => call('withdrawPackage', { runId, attempt, manifestSha256 }))
        .catch(() => undefined);
    }
    setStatus({ step: 'withdrawn', error });
  }, []);

  /** Registers a result. The backend checks it against plan and rules once more. */
  const register = useCallback(async (pkg: HandoverPackage) => {
    const { current } = run;
    const known = permit.current;
    if (!current || !known || registered.current) return;
    const failed = pkg.state === 'FAILED';
    await call('recordRunSummary', {
      runId: known.runId,
      attempt: known.attempt,
      state: pkg.state,
      counts: pkg.counts,
      largestFileBytes: pkg.largestFileBytes,
      partSizes: failed ? [] : pkg.parts.map(({ blob }) => blob.size),
      manifestSha256: failed ? null : pkg.manifestSha256,
      diagnostics: current.diagnostics,
    });
    registered.current = true;
  }, []);

  const pack = useCallback(async () => {
    const current = run.current;
    if (!current || !digester.current) return;
    setStatus({ step: 'packing' });
    let pkg: HandoverPackage;
    try {
      pkg = await buildPackage(current.plan, current.issues, digester.current, new Date());
    } catch (error) {
      setStatus(
        pausedWith(
          current,
          error instanceof EvidlixError
            ? error
            : new EvidlixError(
                'PROVIDER_UNAVAILABLE',
                'This browser could not build a package that passes its own check. It may be low on memory: close other tabs or select fewer files.',
              ),
        ),
      );
      report('pauseRun');
      return;
    }
    let error: EvidlixError | null = null;
    try {
      await register(pkg);
    } catch (reason) {
      error = asError(reason);
      if (isRefusal(error)) return withdraw(error);
    }
    if (run.current !== current) return;
    setStatus({
      step: 'ready',
      pkg,
      retryable: current.hasRetryableFailures,
      checking: null,
      saved: [],
      error,
    });
  }, [register, report, withdraw]);

  const execute = useCallback(
    async (work: (signal: AbortSignal) => Promise<void>) => {
      controller.current = new AbortController();
      registered.current = false;
      setStatus({ step: 'running', progress: null, throttledUntil: 0 });
      try {
        await work(controller.current.signal);
      } catch (error) {
        setStatus(pausedWith(run.current, asError(error)));
        report('pauseRun');
        return;
      } finally {
        cancelAnimationFrame(frame.current);
      }
      await pack();
    },
    [pack, report],
  );

  const start = useCallback(
    (draft: PlanDraft) =>
      execute(async (signal) => {
        run.current = null;
        permit.current = null;
        const request = {
          requestId: crypto.randomUUID(),
          title: draft.handover.title,
          scopeType: draft.scopeType,
          requested: draft.preview.issues.length + draft.preview.notAccessible.length,
          content: draft.content,
          restricted: draft.restricted,
        };
        // If the answer was lost, asking again with the same ID finds the same run.
        const started = await call('startRun', request).catch((error: unknown) => {
          if (asError(error).code !== 'PROVIDER_UNAVAILABLE') throw error;
          return call('startRun', request);
        });
        permit.current = started;
        const jira = createJira((wait) =>
          setStatus((now) =>
            now.step === 'running' ? { ...now, throttledUntil: Date.now() + wait } : now,
          ),
        );
        digester.current ??= createDigester();
        run.current = new ExportRun(
          { ...draft, runId: started.runId, startedAt: started.startedAt, limits: started.limits },
          jira,
          digester.current,
          (progress) => {
            // Large exports report thousands of times; draw once per frame.
            cancelAnimationFrame(frame.current);
            frame.current = requestAnimationFrame(() =>
              setStatus((now) => (now.step === 'running' ? { ...now, progress } : now)),
            );
          },
        );
        await run.current.run(signal);
      }),
    [execute],
  );

  /** Asks for permission again, then works. Used to resume, retry and rebuild. */
  const proceed = useCallback(
    (work: (current: ExportRun, signal: AbortSignal) => Promise<void>) =>
      execute(async (signal) => {
        const current = run.current;
        const known = permit.current;
        if (!current || !known) {
          throw new EvidlixError('CANCELLED', 'Go back and start the export again.');
        }
        await reports.current;
        const { runId, attempt } = known;
        permit.current = await call('continueRun', { runId, attempt });
        current.useLimits(permit.current.limits);
        await work(current, signal);
      }),
    [execute],
  );

  const resume = useCallback(() => proceed((current, signal) => current.run(signal)), [proceed]);

  /** Packages what was collected so far, clearly marked as partial. */
  const packPartial = useCallback(
    () => proceed((current, signal) => current.recheckCollected(signal)),
    [proceed],
  );

  const cancel = useCallback(() => controller.current?.abort(), []);

  /**
   * Hands over one file, after checking first. Jira has to confirm that this
   * user can still see everything in the package, and the backend that the
   * plan, the rules and the package itself still allow it. If either check
   * cannot be completed, nothing is downloaded.
   */
  const download = async (target: Download) => {
    const current = run.current;
    const known = permit.current;
    if (status.step !== 'ready' || status.checking !== null || !current || !known) return;
    const { pkg } = status;
    if (pkg.state === 'FAILED') return;
    const update = (change: Partial<Extract<ExportStatus, { step: 'ready' }>>) =>
      setStatus((now) => (now.step === 'ready' && now.pkg === pkg ? { ...now, ...change } : now));
    const { signal } = (controller.current = new AbortController());
    update({ checking: target, error: null });
    try {
      await register(pkg);
      if (!(await current.confirm(signal))) return withdraw(CHANGED, pkg);
      if (target === 'report' && !(await current.confirmReport(signal))) {
        update({
          checking: null,
          error: new EvidlixError(
            'FORBIDDEN',
            'Access to an omitted item could not be confirmed. Start a new handover to refresh the internal report.',
          ),
        });
        return;
      }
      const reference: PackageReference = {
        runId: known.runId,
        attempt: known.attempt,
        manifestSha256: pkg.manifestSha256,
      };
      await call('authorizeDownload', {
        ...reference,
        part: target === 'report' ? null : target + 1,
      });
      // The view may have been left while the checks were running.
      if (run.current !== current || signal.aborted) return;
      if (target === 'report') save(pkg.internalReport, 'evidlix-internal-report.csv');
      else save(pkg.parts[target].blob, pkg.parts[target].name);
      update({ checking: null, saved: [...new Set([...status.saved, target])] });
    } catch (reason) {
      const error = asError(reason);
      if (isRefusal(error)) withdraw(error, pkg);
      else update({ checking: null, error: error.code === 'CANCELLED' ? null : error });
    }
  };

  const reset = useCallback(() => {
    controller.current?.abort();
    if (status.step === 'paused') report('cancelRun');
    run.current = null;
    permit.current = null;
    setStatus({ step: 'idle' });
  }, [report, status.step]);

  return { status, start, resume, cancel, packPartial, download, reset };
}
