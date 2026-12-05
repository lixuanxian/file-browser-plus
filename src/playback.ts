import * as vscode from 'vscode';
import { posix } from 'node:path';
import { runWorker } from './worker';
import { t } from './text';

export async function readLimited(uri: vscode.Uri, maximum: number, unit: 'MiB' | 'MB' = 'MiB', stat?: vscode.FileStat): Promise<Uint8Array> {
  const limit = maximum * (unit === 'MB' ? 1_000_000 : 1024 * 1024);
  const message = t(`Preview limit: ${maximum} ${unit}.`, `此预览的大小上限为 ${maximum} ${unit}。`);
  if ((stat ?? await vscode.workspace.fs.stat(uri)).size > limit) throw new Error(message);
  const bytes = await vscode.workspace.fs.readFile(uri);
  if (bytes.byteLength > limit) throw new Error(message);
  return bytes;
}

class PlaybackCoordinator {
  private owner: MediaEndpoint | undefined;
  private latest = 0;
  private queue = Promise.resolve();
  claim(client: MediaEndpoint, request: number): void {
    const version = ++this.latest;
    this.queue = this.queue.then(async () => {
      if (version !== this.latest || client.closed) return;
      if (this.owner && this.owner !== client) {
        if (!await this.owner.pause()) return;
        this.owner = undefined;
      }
      if (version !== this.latest || client.closed) return;
      this.owner = client;
      await client.send({ type: 'playGranted', request });
    }).catch(() => undefined);
  }
  release(client: MediaEndpoint): void {
    if (this.owner === client) this.owner = undefined;
  }
}
const playback = new PlaybackCoordinator();

export class MediaEndpoint {
  private source: vscode.Uri | undefined;
  private decoder: AbortController | undefined;
  private acknowledge: ((paused: boolean) => void) | undefined;
  private sequence = 0;
  private readonly listener: vscode.Disposable;
  closed = false;
  constructor(private readonly webview: vscode.Webview, private readonly video = false, private readonly format?: string) {
    this.listener = webview.onDidReceiveMessage(msg => {
      if (msg?.action === 'playClaim' && this.source && Number.isSafeInteger(msg.request)) playback.claim(this, msg.request);
      if (msg?.action === 'pausedAck' && msg.sequence === this.sequence) this.acknowledge?.(true);
      if (msg?.action === 'decode' && msg.track === this.source?.toString()) void this.decode();
    });
  }
  select(uri: vscode.Uri): void {
    this.decoder?.abort();
    this.decoder = undefined;
    this.source = uri;
  }
  send(msg: object): Thenable<boolean> { return this.webview.postMessage(msg); }
  async pause(): Promise<boolean> {
    if (this.closed) return true;
    const sequence = ++this.sequence;
    return new Promise(resolve => {
      const finish = (paused: boolean) => { clearTimeout(timer); this.acknowledge = undefined; resolve(paused); };
      const timer = setTimeout(() => finish(false), 2000);
      this.acknowledge = finish;
      void Promise.resolve(this.send({ type: 'pausePlayback', sequence })).then(delivered => {
        if (!delivered && this.sequence === sequence) this.acknowledge?.(true);
      }, () => this.acknowledge?.(this.closed));
    });
  }
  private async decode(): Promise<void> {
    if (!this.source || this.decoder) return;
    const uri = this.source;
    const controller = this.decoder = new AbortController();
    const { signal } = controller;
    try {
      const bytes = await readLimited(uri, 64);
      const result = await runWorker<{ bytes: Uint8Array; mime: string }>('media-worker',
        { bytes, video: this.video, ext: this.format ?? posix.extname(uri.path).slice(1).toLowerCase() }, signal, 70000);
      if (!signal.aborted) await this.send({ type: 'decode', track: uri.toString(), ...result });
    } catch (error) {
      if (!signal.aborted) await this.send({ type: 'decode', track: uri.toString(), error: error instanceof Error ? error.message : String(error) });
    } finally { if (this.decoder === controller) this.decoder = undefined; }
  }
  dispose(): void {
    this.closed = true;
    this.acknowledge?.(true);
    playback.release(this);
    this.decoder?.abort();
    this.listener.dispose();
  }
}
