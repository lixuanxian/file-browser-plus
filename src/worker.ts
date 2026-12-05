import { join } from 'node:path';
import { Worker } from 'node:worker_threads';

export class ExpandedSizeError extends Error {
  constructor(message: string, readonly size: number) { super(message); }
}

export function runWorker<T>(name: string, data: object, signal: AbortSignal, timeoutMs = 20000): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(join(__dirname, name + '.cjs'), { workerData: data, resourceLimits: { maxOldGenerationSizeMb: 192 } });
    const abort = () => finish(new Error('Preview cancelled.'));
    const timer = setTimeout(() => finish(new Error('The preview exceeded its time limit.')), timeoutMs);
    function finish(error?: Error, result?: T): void {
      signal.removeEventListener('abort', abort);
      clearTimeout(timer);
      worker.removeAllListeners();
      void worker.terminate().catch(() => undefined).then(() => {
        if (error) reject(error); else resolve(result as T);
      });
    }
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', message => {
      if (typeof message.expandedSize === 'number') finish(new ExpandedSizeError(message.error, message.expandedSize));
      else if ('error' in message) finish(new Error(String(message.error)));
      else finish(undefined, message.result);
    });
    worker.once('error', finish);
    worker.once('exit', code => finish(new Error('The preview reader exited (' + code + ').')));
  });
}
