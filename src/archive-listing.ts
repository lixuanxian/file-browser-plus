import * as vscode from 'vscode';
import { posix } from 'node:path';
import type { ArchiveIndex } from './archive-index';
import { fileFormat } from './formats';
import { previewLimit } from './preview-limit';
import { approvedFileSize, confirmPreviewSize, readPreviewFile } from './preview-read';
import { ExpandedSizeError, runWorker } from './worker';

const cacheLifetime = 60_000;

export interface ArchiveDirectory extends ArchiveIndex {
  mtime: number;
  size: number;
  bytesRead: number;
  format: string;
}
interface CachedListing {
  uri: string;
  directory: ArchiveDirectory;
  expires: number;
}

type ArchiveInput = { bytes: Uint8Array } | { filePath: string; maximum: number };

export async function archiveInput(uri: vscode.Uri, signal: AbortSignal, limit: number, stat?: vscode.FileStat): Promise<ArchiveInput> {
  return uri.scheme === 'file'
    ? { filePath: uri.fsPath, maximum: await approvedFileSize(uri, signal, limit, stat) }
    : { bytes: await readPreviewFile(uri, signal, limit, stat) };
}

export async function readArchive<T>(input: ArchiveInput, uri: vscode.Uri, format: string, signal: AbortSignal,
  limit: number, member?: { index: number; path: string }): Promise<T> {
  const name = posix.basename(uri.path);
  const run = (maximum: number) => runWorker<T>('archive-worker', {
    ...input, name, format, member, limit: maximum, zh: /^zh\b/i.test(vscode.env.language)
  }, signal);
  try { return await run(limit); }
  catch (error) {
    if (!(error instanceof ExpandedSizeError)) throw error;
    await confirmPreviewSize(member?.path ?? name, error.size, limit, signal, true);
    return run(Infinity);
  }
}

export class ArchiveListing implements vscode.Disposable {
  private cached: CachedListing | undefined;
  private expiry: ReturnType<typeof setTimeout> | undefined;
  private idle: Promise<void> = Promise.resolve();

  read(uri: vscode.Uri, signal: AbortSignal, format = fileFormat(uri.path)): Promise<ArchiveDirectory> {
    const key = uri.toString();
    if (this.cached && this.cached.uri !== key) this.clear();
    // Providers cannot cancel readFile. Wait for the previous read to settle before starting another.
    const next = this.idle.then(async () => {
      signal.throwIfAborted();
      const stat = await vscode.workspace.fs.stat(uri);
      signal.throwIfAborted();
      const cached = this.cached;
      const limit = previewLimit();
      if (cached && cached.uri === key && cached.directory.format === format && cached.directory.size === stat.size && cached.directory.mtime === stat.mtime &&
          Math.max(stat.size, cached.directory.bytesRead) <= limit &&
          Date.now() < cached.expires) return cached.directory;
      this.clear();
      const input = await archiveInput(uri, signal, limit, stat);
      const index = await readArchive<ArchiveIndex>(input, uri, format, signal, limit);
      signal.throwIfAborted();
      const directory = { ...index, mtime: stat.mtime, size: stat.size, bytesRead: 'bytes' in input ? input.bytes.byteLength : stat.size, format };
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
