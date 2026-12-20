import * as vscode from 'vscode';
import { lstat, type Dirent, type Stats } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { sep } from 'node:path';
import { FileKind, ScanCancelled, scanDirectory, type FileSystem, type ScanOptions, type SizeNode } from './scanner';

export type MeasurementOptions = Pick<ScanOptions, 'isCancelled' | 'onProgress' | 'concurrency'>;

function fileKind(value: Dirent | Stats): number {
  return value.isSymbolicLink() ? FileKind.SymbolicLink : value.isDirectory() ? FileKind.Directory
    : value.isFile() ? FileKind.File : FileKind.Unknown;
}

export function fileSystem(root: vscode.Uri): FileSystem {
  if (root.scheme === 'file') {
    // Paths here are built only from readdir names, relative to the selected root.
    const base = root.fsPath.endsWith(sep) ? root.fsPath : root.fsPath + sep;
    return {
      readDirectory: async path => {
        const entries = await readdir(base + path, { withFileTypes: true });
        return entries.map(entry => [entry.name, fileKind(entry)]);
      },
      // Use the lightweight callback API on the per-file hot path. Never follow child links.
      stat: path => new Promise((resolve, reject) => {
        lstat(base + path, (error, value) => {
          if (error) reject(error);
          else resolve({ type: fileKind(value), size: value.size });
        });
      })
    };
  }
  const uri = (path: string) => path ? vscode.Uri.joinPath(root, path) : root;
  return {
    readDirectory: path => vscode.workspace.fs.readDirectory(uri(path)),
    stat: path => vscode.workspace.fs.stat(uri(path))
  };
}

/** Explicit measurements include every descendant regardless of workspace exclusions. */
export function scanFolder(root: vscode.Uri, options: MeasurementOptions = {}): Promise<SizeNode> {
  return scanDirectory(fileSystem(root), root.path.split('/').pop() || root.fsPath, { ...options, exclude: [] });
}

/** Follow an explicitly selected link once; recursive scanning still skips child links. */
export async function measureResource(uri: vscode.Uri, options: MeasurementOptions = {}, metadata?: vscode.FileStat): Promise<SizeNode> {
  if (options.isCancelled?.()) throw new ScanCancelled();
  const stat = metadata ?? await vscode.workspace.fs.stat(uri);
  if (options.isCancelled?.()) throw new ScanCancelled();
  if (stat.type & FileKind.Directory) return scanFolder(uri, options);
  if (!(stat.type & FileKind.File)) throw new Error('This filesystem entry does not expose a file or directory size.');
  return {
    name: uri.path.split('/').pop() || uri.fsPath, path: '', kind: 'file', size: stat.size,
    files: 1, folders: 0, errors: 0, skipped: 0, children: []
  };
}
