import { parentPort, workerData } from 'node:worker_threads';
import { createGunzip } from 'node:zlib';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import Bunzip from 'seek-bzip';
import { XzReadableStream } from 'xz-decompress';
import { Decompress } from 'fzstd';
import { ArchiveSession } from 'streamarchive';
import { maxArchiveEntries, readableEntry } from './archive-index';
import { previewLimit } from './preview-limit';

const { bytes, filePath, maximum, name, zh, member, limit = previewLimit() } = workerData;
const label = (english, chinese) => (zh ? chinese : english);
const filtersBySuffix = new Map([
  ['gz', 'gzip'],
  ['tgz', 'gzip'],
  ['bz2', 'bzip2'],
  ['tbz', 'bzip2'],
  ['tbz2', 'bzip2'],
  ['xz', 'xz'],
  ['txz', 'xz'],
  ['zst', 'zstd'],
  ['tzst', 'zstd']
]);
const containers = new Map([
  ['zip', /^zip\b/],
  ['7z', /^7-zip/],
  ['rar', /^rar/]
]);
class PreviewError extends Error {}
const unavailable = () => new PreviewError(label('This archive member is unavailable.', '无法预览此压缩包条目。'));
function checkSize(size) {
  if (size > limit) {
    const error = new PreviewError(label('Expanded data exceeds the preview limit.', '展开后的数据超过预览上限。'));
    error.expandedSize = size;
    throw error;
  }
}
function metadata(entry) {
  const type =
    entry.isSymlink || entry.hardlinkTarget
      ? 'link'
      : entry.isDirectory
        ? 'directory'
        : entry.isFile
          ? 'file'
          : 'other';
  return {
    path: entry.path.length > 2048 ? entry.path.slice(0, 2048) + '…' : entry.path,
    type,
    size: entry.size ?? null,
    encrypted: !!entry.isEncrypted
  };
}

function output(keep) {
  let size = 0;
  const chunks = [];
  return {
    append(chunk) {
      size += chunk.byteLength;
      checkSize(size);
      if (keep) chunks.push(chunk);
    },
    get size() {
      return size;
    },
    bytes() {
      return Buffer.concat(chunks, size);
    }
  };
}

async function singleFile(session, item, format, filter) {
  const path =
    format === 'raw' && item?.path && item.path !== 'data' ? item.path :
      name.lastIndexOf('.') > 0 ? name.slice(0, name.lastIndexOf('.')) : name + '.out';
  const entry = { path, type: 'file', size: null, encrypted: false };
  if (member && (member.index !== 0 || path !== member.path || !readableEntry(entry))) throw unavailable();
  const result = output(!!member);
  if (format === 'raw') {
    for (let chunk; (chunk = await session.readChunk()); ) result.append(chunk);
  } else if (format !== 'empty file') {
    // Auto-detection can recognize an inner TAR, ZIP or mtree. The single-file view needs the entire outer stream.
    const source = () => filePath ? createReadStream(filePath) : Readable.from([bytes]);
    if (filter === 'gzip') {
      for await (const chunk of source().compose(createGunzip())) result.append(chunk);
    } else if (filter === 'xz') {
      for await (const chunk of new XzReadableStream(Readable.toWeb(source()))) result.append(chunk);
    } else if (filter === 'zstd') {
      const decoder = new Decompress(chunk => result.append(chunk));
      for await (const chunk of source()) decoder.push(chunk);
      decoder.push(new Uint8Array(), true);
    } else {
      let block = Buffer.alloc(65536),
        used = 0;
      Bunzip.decode(
        filePath ? await readFile(filePath) : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        {
          writeByte(value) {
            block[used++] = value;
            if (used === block.length) {
              result.append(block);
              if (member) block = Buffer.alloc(65536);
              used = 0;
            }
          }
        },
        true
      );
      result.append(block.subarray(0, used));
    }
  }
  entry.size = result.size;
  return member ? result.bytes() : { entries: [entry], truncated: false };
}

async function read() {
  const selected = workerData.format ?? name.toLowerCase();
  const detect = workerData.format === 'archive';
  const suffix = selected.split('.').pop();
  if (filePath && (await stat(filePath)).size > maximum)
    throw new PreviewError(label('The file has grown. Reopen the preview.', '文件已增大。请重新打开预览。'));
  const session = await ArchiveSession.open(filePath ?? bytes);
  try {
    const filters = session.filterNames();
    const filter = detect ? filters.at(-1) : filtersBySuffix.get(suffix);
    if (detect && filters.some(layer => ![...filtersBySuffix.values()].includes(layer))) throw Error();
    if (filter && filters.at(-1) !== filter) throw Error();
    const standalone = filter && !detect && !suffix.startsWith('t') && !/(?:^|\.)tar\.[^.]+$/.test(selected);
    // libarchive applies stacked filters together. Opening a standalone stream should expose exactly one layer.
    if ((detect || standalone) && filters.length > 1) return await singleFile(session, undefined, 'nested', filter);
    let item = await session.nextEntry();
    const format = session.formatName()?.toLowerCase() ?? '';
    const container = detect ? /^(zip\b|7-zip|rar)|tar|pax/ : containers.get(suffix) ?? /tar|pax/;
    if (standalone || (detect && filter && !container.test(format))) return await singleFile(session, item, format, filter);
    if (!container.test(format)) throw Error();
    const filteredTar = filters.length > 0 && /tar|pax/.test(format);
    const entries = [];
    while (item && entries.length < maxArchiveEntries) {
      const entry = metadata(item);
      if (filteredTar) checkSize(session.bytesUncompressed() + (entry.size ?? 0));
      if (member && entries.length === member.index) {
        if (entry.path !== member.path || !readableEntry(entry)) throw unavailable();
        checkSize(entry.size ?? 0);
        const data = output(true);
        for (let chunk; (chunk = await session.readChunk()); ) data.append(chunk);
        if (entry.size !== null && data.size !== entry.size) throw unavailable();
        return data.bytes();
      }
      entries.push(entry);
      item = await session.nextEntry();
    }
    if (member) throw unavailable();
    return { entries, truncated: !!item };
  } finally {
    await session.close();
  }
}

read().then(
  (result) => {
    const transfer = member && result.buffer.byteLength === result.byteLength ? [result.buffer] : [];
    parentPort.postMessage({ result }, transfer);
  },
  (error) => {
    const encrypted = /encrypt|passphrase|password/i.test(error.message);
    const message =
      error instanceof PreviewError
        ? error.message
        : encrypted
          ? label('The archive or member is encrypted.', '压缩包或条目已加密。')
          : member
            ? unavailable().message
            : label(
                'Cannot read the archive directory. The file may be damaged or unsupported.',
                '无法读取压缩包目录。文件可能已损坏，或使用了不支持的格式。'
              );
    parentPort.postMessage({ error: message, expandedSize: error.expandedSize });
  }
);
