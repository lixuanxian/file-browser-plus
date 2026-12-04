import { parentPort, workerData } from 'node:worker_threads';
import { createGunzip } from 'node:zlib';
import Bunzip from 'seek-bzip';
import { XzReadableStream } from 'xz-decompress';
import { Decompress } from 'fzstd';
import { ArchiveSession } from 'streamarchive';
import { maxArchiveEntries, maxMemberSize, readableEntry } from './archive-index';

const { bytes, name, zh, member } = workerData;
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
  if (size > maxMemberSize)
    throw new PreviewError(
      label('The expanded stream exceeds the 128 MiB preview limit.', '展开后的数据流超过了 128 MiB 的预览上限。')
    );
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
    format === 'raw' && item?.path && item.path !== 'data' ? item.path : name.slice(0, name.lastIndexOf('.'));
  const entry = { path, type: 'file', size: null, encrypted: false };
  if (member && (member.index !== 0 || path !== member.path || !readableEntry(entry))) throw unavailable();
  const result = output(!!member);
  if (format === 'raw') {
    for (let chunk; (chunk = await session.readChunk()); ) result.append(chunk);
  } else if (format !== 'empty file') {
    // Auto-detection can recognize an inner TAR, ZIP or mtree. The single-file view needs the entire outer stream.
    if (filter === 'gzip') {
      const stream = createGunzip();
      stream.end(bytes);
      for await (const chunk of stream) result.append(chunk);
    } else if (filter === 'xz') {
      for await (const chunk of new XzReadableStream(new Blob([bytes]).stream())) result.append(chunk);
    } else if (filter === 'zstd') {
      new Decompress((chunk) => result.append(chunk)).push(bytes, true);
    } else {
      let block = Buffer.alloc(65536),
        used = 0;
      Bunzip.decode(
        Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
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
  const suffix = name.split('.').pop().toLowerCase();
  const filter = filtersBySuffix.get(suffix);
  const standalone = filter && !suffix.startsWith('t') && !/\.tar\.[^.]+$/i.test(name);
  const session = await ArchiveSession.open(bytes);
  try {
    const filters = session.filterNames();
    if (filter && filters.at(-1) !== filter) throw Error();
    // libarchive applies stacked filters together. Opening a standalone stream should expose exactly one layer.
    if (standalone && filters.length > 1) return await singleFile(session, undefined, 'nested', filter);
    let item = await session.nextEntry();
    const format = session.formatName()?.toLowerCase() ?? '';
    if (standalone) return await singleFile(session, item, format, filter);
    if (!(containers.get(suffix) ?? /tar|pax/).test(format)) throw Error();
    const filteredTar = filters.length > 0 && /tar|pax/.test(format);
    const entries = [];
    while (item && entries.length < maxArchiveEntries) {
      const entry = metadata(item);
      if (filteredTar) checkSize(session.bytesUncompressed() + (entry.size ?? 0));
      if (member && entries.length === member.index) {
        if (entry.path !== member.path || !readableEntry(entry)) throw unavailable();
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
    parentPort.postMessage({ error: message });
  }
);
