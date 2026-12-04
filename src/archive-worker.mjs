import { parentPort, workerData } from 'node:worker_threads';
import { createGunzip } from 'node:zlib';
import { ArchiveSession } from 'streamarchive';
import { formatSize, terminalText } from './format';
import { escapeHtml } from './html';

const { bytes, name, unitSystem, zh } = workerData;
const label = (english, chinese) => zh ? chinese : english;
const maxEntries = 1000;
const maxExpanded = 128 * 1024 * 1024;
const filtersBySuffix = new Map([
  ['gz', 'gzip'], ['tgz', 'gzip'], ['bz2', 'bzip2'], ['tbz', 'bzip2'], ['tbz2', 'bzip2'],
  ['xz', 'xz'], ['txz', 'xz'], ['zst', 'zstd'], ['tzst', 'zstd']
]);
const containerFormats = new Map([['zip', /^zip\b/], ['7z', /^7-zip/], ['rar', /^rar/]]);
const unreadable = label('Cannot read the archive directory. The file may be damaged or unsupported.',
  '无法读取压缩包目录。文件可能已损坏，或使用了不支持的格式。');

class PreviewLimit extends Error {}

function checkExpansion(size) {
  if (size > maxExpanded) throw new PreviewLimit(label('The expanded stream exceeds the 128 MiB preview limit.',
    '展开后的数据流超过了 128 MiB 的预览上限。'));
}

function entryRow(entry) {
  const link = entry.isSymlink || entry.hardlinkTarget;
  const type = entry.isDirectory ? label('Folder', '文件夹') : link ? label('Link', '链接') :
    entry.isFile ? label('File', '文件') : label('Other', '其他');
  const size = entry.isFile && !link && entry.size != null ? formatSize(entry.size, unitSystem) : '—';
  const path = entry.path.length > 2048 ? entry.path.slice(0, 2048) + '…' : entry.path;
  return '<tr><td><bdi>' + escapeHtml(terminalText(path)) + '</bdi></td><td>' + type +
    (entry.isEncrypted ? label(' (encrypted)', '（已加密）') : '') + '</td><td>' + size + '</td></tr>';
}

function listing(rows, truncated) {
  if (!rows.length) return '<p>' + label('This archive is empty.', '此压缩包为空。') + '</p>';
  const count = rows.length;
  const summary = truncated
    ? label(`Showing the first ${count} entries.`, `仅显示前 ${count} 个条目。`)
    : label(`${count} ${count === 1 ? 'entry' : 'entries'}`, `共 ${count} 个条目`);
  return '<p class="note">' + summary + '</p><div class="scroll"><table><thead><tr><th scope="col">' +
    label('Path', '路径') + '</th><th scope="col">' + label('Type', '类型') + '</th><th scope="col">' +
    label('Uncompressed size', '原始大小') + '</th></tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
}

async function singleFile(session, entry, format, filter) {
  // A raw stream usually has no stored size. Count chunks without retaining the payload.
  let size = null;
  if (format === 'raw') {
    size = 0;
    for (let chunk; (chunk = await session.readChunk());) {
      size += chunk.byteLength;
      checkExpansion(size);
    }
  } else if (format === 'empty file') {
    size = 0;
  } else if (filter === 'gzip') {
    // Plain text and zero-filled files can also be valid mtree or TAR input.
    const stream = createGunzip();
    stream.end(bytes);
    size = 0;
    for await (const chunk of stream) {
      size += chunk.length;
      checkExpansion(size);
    }
  }
  const path = format === 'raw' && entry?.path && entry.path !== 'data' ? entry.path : name.slice(0, name.lastIndexOf('.'));
  return listing([entryRow({ path, size, isFile: true })], false);
}

async function render() {
  const session = await ArchiveSession.open(bytes);
  try {
    const suffix = name.split('.').pop().toLowerCase();
    const filter = filtersBySuffix.get(suffix);
    const standalone = filter && !suffix.startsWith('t') && !/\.tar\.[^.]+$/i.test(name);
    const filters = session.filterNames();
    if (filter && !filters.includes(filter)) throw new Error(unreadable);
    let entry = await session.nextEntry();
    const format = session.formatName()?.toLowerCase() ?? '';
    if (standalone) return await singleFile(session, entry, format, filter);
    // libarchive's unfiltered "raw" fallback accepts arbitrary non-archive bytes.
    const expected = containerFormats.get(suffix) ?? /tar|pax/;
    if (!expected.test(format)) throw new Error(unreadable);
    const filteredTar = filters.length > 0 && /tar|pax/.test(format);
    const rows = [];
    while (entry && rows.length < maxEntries) {
      rows.push(entryRow(entry));
      // Skipping to the next TAR header consumes the intervening filtered bytes.
      if (filteredTar) checkExpansion(session.bytesUncompressed() + (entry.size ?? 0));
      entry = await session.nextEntry();
    }
    return listing(rows, Boolean(entry));
  } finally {
    await session.close();
  }
}

render().then(result => parentPort.postMessage({ result }), error => {
  const encrypted = /encrypt|passphrase|password/i.test(error.message);
  const message = error instanceof PreviewLimit ? error.message : encrypted
    ? label('The archive directory is encrypted.', '压缩包目录已加密。') : unreadable;
  parentPort.postMessage({ error: message });
});
