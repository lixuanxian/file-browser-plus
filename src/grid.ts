import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Webview } from 'vscode';
import { t } from './text';

interface Request { id: number; table: number; start: number; column: number; size: number; query: string; full: boolean; }
export class GridSession {
  private readonly worker: Worker;
  private active: Request | undefined;
  private next: Request | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private failure: string | undefined;

  constructor(private readonly webview: Webview, data: object, signal: AbortSignal) {
    this.worker = new Worker(join(__dirname, 'grid-worker.cjs'), { workerData: data, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    const stop = () => { clearTimeout(this.timer); void this.worker.terminate(); };
    signal.addEventListener('abort', stop, { once: true });
    const fail = (message: string) => {
      if (this.failure || signal.aborted) return;
      this.failure = message;
      const id = (this.next ?? this.active)?.id;
      if (id !== undefined) void webview.postMessage({ type: 'grid', id, error: message });
      stop();
    };
    this.worker.on('error', error => fail(error.message));
    this.worker.on('exit', code => fail(t('Data reader stopped', '数据读取器已停止') + ' (' + code + ')'));
    this.worker.on('message', reply => {
      clearTimeout(this.timer);
      if (reply.fatal) { fail(String(reply.fatal)); return; }
      if (!this.active || signal.aborted) return;
      void webview.postMessage({ type: 'grid', id: this.active.id, ...reply });
      this.active = undefined;
      if (this.next) { const next = this.next; this.next = undefined; this.request(next); }
    });
    this.timeout = () => fail(t('The data reader exceeded its time limit.', '数据读取超时。'));
  }
  private readonly timeout: () => void;
  request(input: Partial<Request>): void {
    const integer = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
    const request = { id: integer(input.id), table: integer(input.table), start: integer(input.start), column: integer(input.column),
      size: input.size === 100 ? 100 : 50, query: typeof input.query === 'string' ? input.query.slice(0, 2048) : '', full: input.full === true };
    if (this.failure) { void this.webview.postMessage({ type: 'grid', id: request.id, error: this.failure }); return; }
    if (this.active) { this.next = request; return; }
    this.active = request;
    clearTimeout(this.timer);
    this.timer = setTimeout(this.timeout, 45000);
    this.worker.postMessage(request);
  }
}
