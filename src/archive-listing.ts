import * as vscode from 'vscode';
import { posix } from 'node:path';
import type { UnitSystem } from './format';
import { readLimited } from './playback';
import { runWorker } from './worker';

const cacheLifetime = 60_000;

interface CachedListing {
  uri: string;
  mtime: number;
  size: number;
  units: UnitSystem;
  html: string;
  expires: number;
}

export class ArchiveListing implements vscode.Disposable {
  private cached: CachedListing | undefined;
  private expiry: ReturnType<typeof setTimeout> | undefined;
  private idle: Promise<void> = Promise.resolve();

  read(uri: vscode.Uri, units: UnitSystem, signal: AbortSignal): Promise<string> {
    const key = uri.toString();
    if (this.cached && this.cached.uri !== key) this.clear();
    // Providers cannot cancel readFile. Wait for the previous read to settle before starting another.
    const next = this.idle.then(async () => {
      signal.throwIfAborted();
      const stat = await vscode.workspace.fs.stat(uri);
      signal.throwIfAborted();
      const cached = this.cached;
      if (cached && cached.uri === key && cached.size === stat.size && cached.mtime === stat.mtime &&
          cached.units === units && Date.now() < cached.expires) return cached.html;
      this.clear();
      const bytes = await readLimited(uri, 200, 'MB', stat);
      signal.throwIfAborted();
      const html = await runWorker<string>('archive-worker', { bytes, name: posix.basename(uri.path),
        unitSystem: units, zh: /^zh\b/i.test(vscode.env.language) }, signal);
      signal.throwIfAborted();
      this.cached = { uri: key, mtime: stat.mtime, size: stat.size, units, html, expires: Date.now() + cacheLifetime };
      this.expiry = setTimeout(() => this.clear(), cacheLifetime);
      return html;
    });
    this.idle = next.then(() => {}, () => { if (!signal.aborted) this.invalidate(uri); });
    return next;
  }

  invalidate(uri: vscode.Uri): void {
    if (this.cached?.uri === uri.toString()) this.clear();
  }

  private clear(): void {
    clearTimeout(this.expiry);
    this.expiry = undefined;
    this.cached = undefined;
  }

  dispose(): void { this.clear(); }
}
