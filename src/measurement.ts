import * as vscode from 'vscode';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { FileKind, ScanCancelled, scanDirectory, type FileSystem, type ScanOptions, type SizeNode } from './scanner';

export type MeasurementOptions = Pick<ScanOptions, 'isCancelled' | 'onProgress' | 'concurrency'>;

export function fileSystem(root: vscode.Uri): FileSystem {
  const uri = (path: string) => path ? vscode.Uri.joinPath(root, path) : root;
  return {
    readDirectory: path => vscode.workspace.fs.readDirectory(uri(path)),
    // Local metadata stays in the extension host instead of one cross-process request per file.
    // Virtual/remote providers continue to use their VS Code filesystem implementation.
    stat: async path => {
      if (root.scheme !== 'file') return vscode.workspace.fs.stat(uri(path));
      const value = await lstat(join(root.fsPath, path));
      return { type: value.isSymbolicLink() ? FileKind.SymbolicLink : value.isDirectory() ? FileKind.Directory
        : value.isFile() ? FileKind.File : FileKind.Unknown, size: value.size };
    }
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
