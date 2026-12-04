import * as vscode from 'vscode';
import { posix } from 'node:path';
import type { ArchiveIndex } from './archive-index';
import { readLimited } from './playback';
import { runWorker } from './worker';

const cacheLifetime = 60_000;

export interface ArchiveDirectory extends ArchiveIndex {
  mtime: number;
  size: number;
}
interface CachedListing {
  uri: string;
  directory: ArchiveDirectory;
  expires: number;
}

export class ArchiveListing implements vscode.Disposable {
  private cached: CachedListing | undefined;
  private expiry: ReturnType<typeof setTimeout> | undefined;
  private idle: Promise<void> = Promise.resolve();

  read(uri: vscode.Uri, signal: AbortSignal): Promise<ArchiveDirectory> {
    const key = uri.toString();
    if (this.cached && this.cached.uri !== key) this.clear();
    // Providers cannot cancel readFile. Wait for the previous read to settle before starting another.
    const next = this.idle.then(async () => {
      signal.throwIfAborted();
      const stat = await vscode.workspace.fs.stat(uri);
      signal.throwIfAborted();
      const cached = this.cached;
      if (cached && cached.uri === key && cached.directory.size === stat.size && cached.directory.mtime === stat.mtime &&
          Date.now() < cached.expires) return cached.directory;
      this.clear();
      const bytes = await readLimited(uri, 200, 'MB', stat);
      signal.throwIfAborted();
      const index = await runWorker<ArchiveIndex>('archive-worker', { bytes, name: posix.basename(uri.path),
        zh: /^zh\b/i.test(vscode.env.language) }, signal);
      signal.throwIfAborted();
      const directory = { ...index, mtime: stat.mtime, size: stat.size };
      this.cached = { uri: key, directory, expires: Date.now() + cacheLifetime };
      this.expiry = setTimeout(() => this.clear(), cacheLifetime);
      return directory;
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
