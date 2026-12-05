import { posix } from 'node:path';
import { formatSize, terminalText, type UnitSystem } from './format';
import { escapeHtml as e } from './html';

export const maxArchiveEntries = 1000;
export interface ArchiveEntry {
  path: string;
  type: 'file' | 'directory' | 'link' | 'other';
  size: number | null;
  encrypted: boolean;
}
export interface ArchiveIndex {
  entries: ArchiveEntry[];
  truncated: boolean;
}

export function memberPath(path: string): string | undefined {
  if (path.length > 2048 || /[\x00-\x1f\x7f]/.test(path)) return;
  const portable = path.replace(/\\/g, '/');
  if (portable.startsWith('/') || portable.split('/').includes('..')) return;
  const relative = posix.normalize(portable).replace(/\/$/, '');
  if (!relative || relative === '.' || /^[a-z]:/i.test(relative)) return;
  return '/' + relative;
}

export function readableEntry(entry: ArchiveEntry): boolean {
  return entry.type === 'file' && !entry.encrypted && !!memberPath(entry.path);
}

export function archiveTable(index: ArchiveIndex, units: UnitSystem, zh: boolean): string {
  const label = (en: string, cn: string) => (zh ? cn : en);
  const count = index.entries.length;
  if (!count) return '<p>' + label('This archive is empty.', '此压缩包为空。') + '</p>';
  const types = {
    directory: label('Folder', '文件夹'),
    file: label('File', '文件'),
    link: label('Link', '链接'),
    other: label('Other', '其他')
  };
  const rows = index.entries.map((entry, i) => {
    const text = '<bdi>' + e(terminalText(entry.path)) + '</bdi>';
    const path = readableEntry(entry)
      ? '<button type="button" class="archive-entry" data-entry="' + i + '">' + text + '</button>'
      : text;
    const type = types[entry.type] + (entry.encrypted ? label(' (encrypted)', '（已加密）') : '');
    const size = entry.type === 'file' && entry.size !== null ? formatSize(entry.size, units) : '—';
    const choose = readableEntry(entry) ? '<button type="button" data-preview-with="' + i + '">' + label('Preview With…', '选择预览方式…') + '</button>' : '';
    return '<tr><td>' + path + '</td><td>' + type + '</td><td>' + size + '</td><td>' + choose + '</td></tr>';
  });
  const summary = index.truncated
    ? label('Showing the first ' + count + ' entries.', '仅显示前 ' + count + ' 个条目。')
    : label(count + ' ' + (count === 1 ? 'entry' : 'entries'), '共 ' + count + ' 个条目');
  return (
    '<p class="note">' +
    summary +
    '</p><div class="scroll"><table><thead><tr><th scope="col">' +
    label('Path', '路径') +
    '</th><th scope="col">' +
    label('Type', '类型') +
    '</th><th scope="col">' +
    label('Uncompressed size', '原始大小') +
    '</th><th scope="col">' + label('Preview', '预览') + '</th></tr></thead><tbody>' +
    rows.join('') +
    '</tbody></table></div>'
  );
}
