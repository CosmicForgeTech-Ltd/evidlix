import { inlineDigester, type Digest, type Digester, type PackedText } from './digest';

/**
 * Hashes and compresses off the main thread so the page stays responsive.
 * If the browser refuses the worker, the same code runs inline.
 */
export function createDigester(): Digester & { dispose(): void } {
  let worker: Worker | null = null;
  let next = 0;
  const waiting = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();

  const abandon = () => {
    worker?.terminate();
    worker = null;
    for (const entry of waiting.values()) entry.reject(new Error('worker unavailable'));
    waiting.clear();
  };

  try {
    worker = new Worker(new URL('./digest.worker.ts', import.meta.url), { type: 'module' });
    worker.onerror = abandon;
    worker.onmessage = (event: MessageEvent<{ id: number; result?: unknown; failed?: true }>) => {
      const entry = waiting.get(event.data.id);
      waiting.delete(event.data.id);
      if (event.data.failed) entry?.reject(new Error('worker failed'));
      else entry?.resolve(event.data.result);
    };
  } catch {
    worker = null;
  }

  const call = async <T>(message: object, fallback: () => Promise<T>): Promise<T> => {
    const target = worker;
    if (!target) return fallback();
    try {
      return await new Promise<T>((resolve, reject) => {
        const id = next++;
        waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
        target.postMessage({ id, ...message });
      });
    } catch {
      return fallback();
    }
  };

  return {
    blob: (blob) => call<Digest>({ blob }, () => inlineDigester.blob(blob)),
    text: (text) => call<PackedText>({ text }, () => inlineDigester.text(text)),
    dispose: abandon,
  };
}
