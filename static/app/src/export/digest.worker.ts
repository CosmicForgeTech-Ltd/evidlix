import { digestBlob, packText } from './digest';

self.onmessage = async (event: MessageEvent<{ id: number; blob?: Blob; text?: string }>) => {
  const { id, blob, text } = event.data;
  try {
    const result = blob ? await digestBlob(blob) : await packText(text ?? '');
    self.postMessage({ id, result });
  } catch {
    self.postMessage({ id, failed: true });
  }
};
