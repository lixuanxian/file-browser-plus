import { parentPort, workerData } from 'node:worker_threads';
import { createReadStream, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import { parse } from 'csv-parse';
import * as XLSX from 'xlsx';
import { asyncBufferFromFile, parquetMetadataAsync, parquetReadObjects, parquetSchema } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import { fromBufferPromise } from 'yauzl';
import { openDatabase, indexRows } from './grid-database.mjs';

const { bytes, kind, ext, zh, filePath, maximum } = workerData;
const width = 40;
const fields = n => Array.from({ length: n }, (_, i) => XLSX.utils.encode_col(i));
function display(v) {
  if (v == null) return null;
  if (ArrayBuffer.isView(v)) return '[' + v.byteLength + (zh ? ' 字节]' : ' bytes]');
  if (v instanceof Date) return v.toISOString();
  return typeof v === 'object' ? JSON.stringify(v, (_, x) => typeof x === 'bigint' ? String(x) : x) : String(v);
}
const clip = v => { const text = display(v); return text && text.length > 512 ? text.slice(0, 512) + '…' : text; };

async function workbook() {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const zip = await fromBufferPromise(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), { lazyEntries: true, autoClose: false });
    try {
      let total = 0;
      if (zip.entryCount > 12000) throw Error(zh ? '工作簿的内部文件过多。' : 'Too many workbook parts.');
      for await (const entry of zip.eachEntry()) {
        total += entry.uncompressedSize;
        if (entry.isEncrypted() || total > 96 * 1024 * 1024) throw Error(zh ? '工作簿解压后超过大小上限，或已加密。' : 'Workbook exceeds the expanded preview limit or is encrypted.');
      }
    } finally { zip.close(); }
  }
  const { SheetNames } = XLSX.read(bytes, { type: 'array', bookSheets: true });
  let active;
  return SheetNames.map(name => ({ name, async prepare() {
    if (active?.name === name) return active;
    active?.close();
    active = undefined;
    const book = XLSX.read(bytes, { type: 'array', sheets: name, dense: true, cellHTML: false, sheetStubs: true });
    const sheet = book.Sheets[name];
    const data = sheet['!data'] ?? [];
    const range = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']) : undefined;
    const store = await indexRows(insert => {
      if (!range) return;
      for (let r = range.s.r; r <= range.e.r; r++) {
        const cells = data[r] ?? [];
        insert(r + 1, cells.map(c => c?.w ?? (c?.v != null ? XLSX.utils.format_cell(c) : c?.f ? '=' + c.f : null)));
        delete data[r];
      }
    });
    return active = { ...store, name, columns: fields(range ? range.e.c + 1 : 0) };
  } }));
}

async function delimited() {
  const block = 64 * 1024;
  function* chunks() {
    for (let i = 0; i < bytes.length; i += block) yield bytes.subarray(i, i + block);
  }
  async function* text() {
    let decoder, size = 0;
    for await (const chunk of filePath ? createReadStream(filePath) : chunks()) {
      size += chunk.length;
      if (filePath && size > maximum) throw changedSize();
      decoder ??= new TextDecoder(chunk[0] === 255 ? 'utf-16le' : chunk[0] === 254 ? 'utf-16be' : 'utf-8');
      yield decoder.decode(chunk, { stream: true });
    }
    if (decoder) yield decoder.decode();
  }
  let header, length = 0, number = 0;
  const store = await indexRows(async insert => {
    const parser = parse({ delimiter: ext === 'tsv' ? '\t' : ',', skip_empty_lines: true,
      relax_column_count: true, max_record_size: 512 * 1024 });
    for await (const row of Readable.from(text()).compose(parser)) {
      length = Math.max(length, row.length);
      if (!header) header = row;
      else insert(++number, row);
    }
  });
  const columns = Array.from({ length }, (_, i) => header[i] || (zh ? '列 ' : 'Column ') + (i + 1));
  return [{ name: ext.toUpperCase(), columns, ...store }];
}

const changedSize = () => Error(zh ? '文件已增大。请重新打开预览。' : 'The file has grown. Reopen the preview.');

async function openTables() {
  if (filePath && statSync(filePath).size > maximum) throw changedSize();
  if (kind === 'workbook' || kind === 'opendocument') return workbook();
  if (kind === 'delimited') return delimited();
  if (kind === 'parquet') {
    const file = filePath ? await asyncBufferFromFile(filePath) : bytes.byteLength === bytes.buffer.byteLength
      ? bytes.buffer : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const metadata = await parquetMetadataAsync(file);
    if (metadata.row_groups.some(g => Number(g.total_byte_size) > 192 * 1024 * 1024)) throw Error(zh ? 'Parquet 行组超过预览内存上限。' : 'Parquet row group exceeds the preview memory limit.');
    const schema = parquetSchema(metadata).children;
    const columns = schema.map(c => c.element.name);
    const read = async (start, end, selected = columns) => (await parquetReadObjects({
      file, metadata, compressors, columns: selected, rowStart: start, rowEnd: end
    })).map(row => selected.map(c => row[c]));
    const total = Number(metadata.num_rows);
    let index;
    return [{ name: 'Parquet', columns, types: schema.map(c => c.element.logical_type?.type || c.element.converted_type || c.element.type || 'STRUCT'),
      async count(q) {
        if (!q) return total;
        index ??= await indexRows(async insert => {
          for (let start = 0; start < total; start += 1024) {
            const batch = await read(start, Math.min(start + 1024, total));
            batch.forEach((row, i) => insert(start + i + 1, row.map(display)));
          }
        });
        return index.count(q);
      },
      async page(q, start, size, col) {
        if (index) return index.page(q, start, size, col, width);
        const rows = size ? await read(start, start + size, columns.slice(col, col + width)) : [];
        return { rows, numbers: rows.map((_, i) => start + i + 1) };
      }
    }];
  }
  const db = await openDatabase({ bytes, filePath, maximum, zh });
  db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
  const names = db.select("SELECT name,wr FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name");
  const quote = s => '"' + s.replaceAll('"', '""') + '"';
  return names.map(([name, withoutRowid]) => {
    const schema = db.select('SELECT name,type,pk,hidden FROM pragma_table_xinfo(:name) ORDER BY cid', { ':name': name });
    const visible = schema.filter(col => Number(col[3]) === 0);
    const columns = visible.map(([col]) => col);
    const rowid = ['rowid','_rowid_','oid'].find(id => !schema.some(([col]) => id === col.toLowerCase()));
    const keys = Number(withoutRowid) ? schema.filter(col => Number(col[2])).sort((a,b) => Number(a[2])-Number(b[2])).map(col => col[0]) : rowid ? [rowid] : [];
    const order = keys.length ? ' ORDER BY ' + keys.map(quote).join(',') : '';
    const from = ' FROM main.' + quote(name) + (keys.length ? '' : ' NOT INDEXED');
    const predicates = columns.map(c => "(typeof(" + quote(c) + ") <> 'blob' AND instr(lower(CAST(" + quote(c) + " AS TEXT)),lower(:query))>0)");
    // Balance wide schemas to stay below SQLite's expression-depth limit.
    function either(terms) {
      if (terms.length < 2) return terms[0] || '0';
      const mid = Math.floor(terms.length / 2);
      return '(' + either(terms.slice(0, mid)) + ' OR ' + either(terms.slice(mid)) + ')';
    }
    const where = ' WHERE ' + either(predicates);
    const suffix = q => from + (q ? where : '');
    return { name, columns, types: visible.map(([,type]) => type),
      count: q => Number(db.select('SELECT count(*)' + suffix(q), q ? { ':query': q } : undefined)[0][0]),
      page(q, start, size, col) {
        const cols = columns.slice(col, col + width);
        if (!cols.length) return { rows: [], numbers: [] };
        // Keep large binary values inside SQLite. Only the byte count belongs in a data cell.
        const projected = cols.map(col => {
          const id = quote(col);
          return "CASE typeof(" + id + ") WHEN 'blob' THEN '[' || length(" + id + ") || '" + (zh ? " 字节]" : " bytes]") +
            "' WHEN 'text' THEN substr(" + id + ",1,513) ELSE " + id + " END";
        });
        const params = { ':size': size, ':start': start };
        if (q) params[':query'] = q;
        const rows = db.select('SELECT ' + projected.join(',') + suffix(q) + order + ' LIMIT :size OFFSET :start', params);
        return { rows, numbers: rows.map((_, i) => start + i + 1) };
      } };
  });
}

const tables = openTables();
// Keep counts for the current search. Page rows are queried on demand.
let previousQuery;
const counts = new Map();
async function countRows(table, q) {
  if (!counts.has(table.name)) counts.set(table.name, await table.count(q));
  return counts.get(table.name);
}

async function query(req) {
  const all = await tables;
  const q = req.query;
  if (previousQuery !== q) { previousQuery = q; counts.clear(); }
  let available = all.map((table, id) => ({ name: table.name, id }));
  if (kind === 'sqlite' && req.full && q) {
    for (const item of available) item.count = await countRows(all[item.id], q);
    available = available.filter(item => item.count);
  }
  const id = available.some(item => item.id === req.table) ? req.table : available[0]?.id;
  const table = all[id]?.prepare ? await all[id].prepare() : all[id];
  if (!table) return { available, total: 0, columns: [], rows: [], start: 0, column: 0, width: 0 };
  const count = await countRows(table, q);
  const start = Math.min(req.start, Math.max(0, Math.floor((count - 1) / req.size) * req.size));
  const column = Math.min(req.column, Math.max(0, Math.floor((table.columns.length - 1) / width) * width));
  const length = Math.min(req.size, count - start);
  const { rows, numbers } = await table.page(q, start, length, column, width);
  return { available, table: id, total: count, start, column, width: table.columns.length,
    columns: table.columns.slice(column, column + width), types: table.types?.slice(column, column + width), rows: rows.map(row => row.map(clip)), numbers };
}
tables.then(() => parentPort.on('message', async req => {
  try { parentPort.postMessage({ result: await query(req) }); }
  catch (error) { parentPort.postMessage({ error: String(error.message || error) }); }
}), error => parentPort.postMessage({ fatal: String(error.message || error) }));
