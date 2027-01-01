import { useCallback, useEffect, useRef, useState } from 'react';
import { EvidlixError } from '../../../../src/shared/errors';
import type { RunSummaryInput } from '../../../../src/shared/types';
import { asError, call, createJira } from '../adapter/bridge';
import type { ExportPlan } from '../domain/model';
import { buildPackage, type HandoverPackage } from '../export/package';
import { createDigester } from '../export/workerDigester';
import { ExportRun, type Progress } from '../jobs/exportRun';

/** A finished package may be downloaded this long before access is checked again. */
export const PACKAGE_LIFETIME_MS = 30 * 60 * 1000;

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
  | { step: 'ready'; pkg: HandoverPackage; expired: boolean; retryable: boolean };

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
  const [historyFailed, setHistoryFailed] = useState(false);
  const run = useRef<ExportRun | null>(null);
  const digester = useRef<ReturnType<typeof createDigester> | null>(null);
  const controller = useRef<AbortController | null>(null);
  const frame = useRef(0);

  const busy = status.step === 'running' || status.step === 'packing';

  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  const readyPackage = status.step === 'ready' && !status.expired ? status.pkg : null;
  useEffect(() => {
    if (!readyPackage) return;
    const timer = setTimeout(
      () => setStatus((now) => (now.step === 'ready' ? { ...now, expired: true } : now)),
      Math.max(0, readyPackage.createdAt + PACKAGE_LIFETIME_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [readyPackage]);

  useEffect(
    () => () => {
      controller.current?.abort();
      digester.current?.dispose();
      digester.current = null;
      cancelAnimationFrame(frame.current);
    },
    [],
  );

  const record = useCallback(async (summary: RunSummaryInput) => {
    try {
      await call('recordRunSummary', summary);
      setHistoryFailed(false);
    } catch {
      // History is a convenience; the package itself is unaffected.
      setHistoryFailed(true);
    }
  }, []);

  const pack = useCallback(async () => {
    const current = run.current;
    if (!current || !digester.current) return;
    setStatus({ step: 'packing' });
    try {
      const pkg = await buildPackage(current.plan, current.issues, digester.current, new Date());
      setStatus({
        step: 'ready',
        pkg,
        expired: false,
        retryable: current.hasRetryableFailures,
      });
      await record({
        runId: current.plan.runId,
        state: pkg.state,
        counts: pkg.counts,
        parts: pkg.parts.length,
        manifestSha256: pkg.manifestSha256,
      });
    } catch {
      setStatus(
        pausedWith(
          current,
          new EvidlixError(
            'PROVIDER_UNAVAILABLE',
            'This browser could not build the package. It may be low on memory: close other tabs or select fewer files.',
          ),
        ),
      );
    }
  }, [record]);

  const execute = useCallback(
    async (work: (signal: AbortSignal) => Promise<void>) => {
      controller.current = new AbortController();
      setStatus({ step: 'running', progress: null, throttledUntil: 0 });
      try {
        await work(controller.current.signal);
      } catch (error) {
        setStatus(pausedWith(run.current, asError(error)));
        return;
      } finally {
        cancelAnimationFrame(frame.current);
      }
      await pack();
    },
    [pack],
  );

  const start = useCallback(
    (draft: PlanDraft) =>
      execute(async (signal) => {
        const started = await call('startRun', {
          title: draft.handover.title,
          scopeType: draft.scopeType,
          content: draft.content,
          restricted: draft.restricted,
        });
        if (draft.preview.issues.length > started.limits.maxIssues) {
          throw new EvidlixError(
            'LIMIT_REACHED',
            `You can now export up to ${started.limits.maxIssues} work items at a time. Go back and choose fewer.`,
          );
        }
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

  const resume = useCallback(
    () =>
      execute(async (signal) => {
        if (!run.current)
          throw new EvidlixError('CANCELLED', 'Go back and start the export again.');
        await run.current.run(signal);
      }),
    [execute],
  );

  const recheck = useCallback(
    () => execute(async (signal) => run.current?.recheck(signal)),
    [execute],
  );

  const cancel = useCallback(() => controller.current?.abort(), []);

  /** Packages what was collected so far, clearly marked as partial. */
  const packPartial = useCallback(
    () =>
      execute(async (signal) => {
        await run.current?.recheckCollected(signal);
      }),
    [execute],
  );

  const reset = useCallback(async () => {
    const current = run.current;
    run.current = null;
    setStatus({ step: 'idle' });
    setHistoryFailed(false);
    if (current && status.step === 'paused') {
      await record({
        runId: current.plan.runId,
        state: 'CANCELLED',
        counts: {
          issuesRequested: current.issues.length,
          issuesIncluded: 0,
          commentsIncluded: 0,
          filesIncluded: 0,
          bytes: 0,
          omitted: 0,
          failed: 0,
        },
        parts: 0,
        manifestSha256: null,
      });
    }
  }, [record, status.step]);

  return {
    status,
    historyFailed,
    start,
    resume,
    recheck,
    cancel,
    packPartial,
    reset,
  };
}
