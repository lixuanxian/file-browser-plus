import * as vscode from 'vscode';
import { posix } from 'node:path';
import { formatSize } from './format';
import { previewLimit } from './preview-limit';
import { t } from './text';

export async function confirmPreviewSize(name: string, size: number, limit: number, signal: AbortSignal, expanded = false): Promise<void> {
  signal.throwIfAborted();
  const amount = formatSize(size, 'decimal');
  const maximum = formatSize(limit, 'decimal');
  const detail = expanded
    ? t(`Expanded data is at least ${amount}.`, `展开后的数据至少为 ${amount}。`)
    : t(`File size is ${amount}.`, `文件大小为 ${amount}。`);
  const proceed = t('Preview Once', '仅此次预览');
  const answer = await vscode.window.showWarningMessage(t(`Preview “${name}” above the ${maximum} limit?`, `“${name}”超过 ${maximum} 的预览上限，是否继续？`),
    { modal: true, detail: detail + ' ' + t('Continuing may use substantial memory.', '继续预览可能会占用较多内存。') }, proceed);
  signal.throwIfAborted();
  if (answer !== proceed) throw new vscode.CancellationError();
}

export async function readPreviewFile(uri: vscode.Uri, signal: AbortSignal, limit = previewLimit(), stat?: vscode.FileStat): Promise<Uint8Array> {
  const maximum = await approvedFileSize(uri, signal, limit, stat);
  const bytes = await vscode.workspace.fs.readFile(uri);
  signal.throwIfAborted();
  if (bytes.byteLength > maximum) await confirmPreviewSize(posix.basename(uri.path), bytes.byteLength, limit, signal);
  return bytes;
}

export async function approvedFileSize(uri: vscode.Uri, signal: AbortSignal, limit = previewLimit(), stat?: vscode.FileStat): Promise<number> {
  const size = (stat ?? await vscode.workspace.fs.stat(uri)).size;
  if (size > limit) await confirmPreviewSize(posix.basename(uri.path), size, limit, signal);
  signal.throwIfAborted();
  return Math.max(size, limit);
}
