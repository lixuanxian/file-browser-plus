import * as vscode from 'vscode';
import { readLimited } from './playback';
import { t } from './text';

const packageRoots = new Set([
  'Index',
  'Index.zip',
  'Data',
  'Metadata',
  'preview.jpg',
  'QuickLook',
  'index.xml',
  'index.apxl'
]);
export async function isIworkPackage(uri: vscode.Uri): Promise<boolean> {
  const entries = await vscode.workspace.fs.readDirectory(uri);
  return entries.some(
    ([name, type]) =>
      (name === 'Index' && type === vscode.FileType.Directory) ||
      (['Index.zip', 'index.xml', 'index.apxl'].includes(name) && type === vscode.FileType.File)
  );
}

export async function readIworkPackage(uri: vscode.Uri, signal: AbortSignal): Promise<Record<string, Uint8Array>> {
  const files: Record<string, Uint8Array> = Object.create(null);
  let size = 0,
    entries = 0;
  async function visit(directory: vscode.Uri, prefix: string, depth: number): Promise<void> {
    for (const [name, type] of await vscode.workspace.fs.readDirectory(directory)) {
      signal.throwIfAborted();
      if (++entries > 12000 || depth > 32) throw Error(t('Too many package entries.', '文稿包内的条目过多。'));
      if ((!prefix && !packageRoots.has(name)) || name === '.' || name === '..' || /[/\\\0]/.test(name)) continue;
      const child = vscode.Uri.joinPath(directory, name);
      if (type === vscode.FileType.Directory) await visit(child, prefix + name + '/', depth + 1);
      else if (type === vscode.FileType.File) {
        const stat = await vscode.workspace.fs.stat(child);
        if (stat.type !== vscode.FileType.File) continue;
        if (size + stat.size > 32 * 1024 * 1024) throw Error(t('Package exceeds 32 MiB.', '文稿包超过 32 MiB。'));
        const bytes = await readLimited(child, 32, 'MiB', stat);
        size += bytes.byteLength;
        if (size > 32 * 1024 * 1024) throw Error(t('Package exceeds 32 MiB.', '文稿包超过 32 MiB。'));
        files[prefix + name] = bytes;
      }
    }
  }
  await visit(uri, '', 0);
  return files;
}
