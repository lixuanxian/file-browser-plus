import { parentPort, workerData } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'csv-parse/sync';
import * as XLSX from 'xlsx';
import initSqlJs from 'sql.js';
import { parquetMetadata, parquetReadObjects, parquetSchema } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import { fromBufferPromise } from 'yauzl';

const { bytes, kind, ext, zh } = workerData;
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
    const zip = await fromBufferPromise(Buffer.from(bytes), { lazyEntries: true, autoClose: false });
    try {
      let total = 0;
      if (zip.entryCount > 12000) throw Error(zh ? '工作簿的内部文件过多。' : 'Too many workbook parts.');
      for await (const entry of zip.eachEntry()) {
        total += entry.uncompressedSize;
        if (entry.isEncrypted() || total > 96 * 1024 * 1024) throw Error(zh ? '工作簿解压后超过大小上限，或已加密。' : 'Workbook exceeds the expanded preview limit or is encrypted.');
      }
    } finally { zip.close(); }
  }
  const book = XLSX.read(bytes, { type: 'array', dense: true, cellHTML: false, sheetStubs: true });
  return book.SheetNames.map(name => {
    const sheet = book.Sheets[name];
    const data = sheet['!data'] ?? [];
    const range = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']) : undefined;
    const first = range?.s.r ?? 0;
    return { name, columns: fields(range ? range.e.c + 1 : 0), total: range ? range.e.r - first + 1 : 0,
      rowNumber: i => i + first + 1,
      row: i => (data[i + first] ?? []).map(c => c?.w ?? (c?.v != null ? XLSX.utils.format_cell(c) : c?.f ? '=' + c.f : null)) };
  });
}

async function openTables() {
  if (kind === 'workbook' || kind === 'opendocument') return workbook();
  if (kind === 'delimited') {
    const source = new TextDecoder(bytes[0] === 255 ? 'utf-16le' : bytes[0] === 254 ? 'utf-16be' : 'utf-8').decode(bytes);
    const records = parse(source, { delimiter: ext === 'tsv' ? '\t' : ',', bom: true, skip_empty_lines: true,
      relax_column_count: true, max_record_size: 512 * 1024 });
    const header = records.shift() ?? [];
    const length = records.reduce((n, row) => Math.max(n, row.length), header.length);
    return [{ name: ext.toUpperCase(), columns: Array.from({ length }, (_, i) => header[i] || (zh ? '列 ' : 'Column ') + (i + 1)),
      total: records.length, row: i => records[i] }];
  }
  if (kind === 'parquet') {
    const file = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const metadata = parquetMetadata(file);
    if (metadata.row_groups.some(g => Number(g.total_byte_size) > 192 * 1024 * 1024)) throw Error(zh ? 'Parquet 行组超过预览内存上限。' : 'Parquet row group exceeds the preview memory limit.');
    const schema = parquetSchema(metadata).children;
    const columns = schema.map(c => c.element.name);
    const read = async (start, end) => (await parquetReadObjects({ file, metadata, compressors, columns, rowStart: start, rowEnd: end }))
      .map(row => columns.map(c => row[c]));
    return [{ name: 'Parquet', columns, types: schema.map(c => c.element.logical_type?.type || c.element.converted_type || c.element.type || 'STRUCT'),
      total: Number(metadata.num_rows), read }];
  }
  const SQL = await initSqlJs({ wasmBinary: readFileSync(join(__dirname, 'sql-wasm.wasm')) });
  const db = new SQL.Database(bytes);
  db.run('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
  const names = db.exec("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name")[0]?.values ?? [];
  const quote = s => '"' + s.replaceAll('"', '""') + '"';
  return names.map(([name]) => {
    const schema = db.exec('SELECT name,type FROM pragma_table_xinfo(?) WHERE hidden=0 ORDER BY cid', [name])[0]?.values ?? [];
    const columns = schema.map(([col]) => col);
    const from = ' FROM main.' + quote(name);
    const predicates = columns.map(c => "(typeof(" + quote(c) + ") <> 'blob' AND instr(lower(CAST(" + quote(c) + " AS TEXT)),lower(?1))>0)");
    // Balance wide schemas to stay below SQLite's expression-depth limit.
    function either(terms) {
      if (terms.length < 2) return terms[0] || '0';
      const mid = Math.floor(terms.length / 2);
      return '(' + either(terms.slice(0, mid)) + ' OR ' + either(terms.slice(mid)) + ')';
    }
    const where = ' WHERE ' + either(predicates);
    const suffix = q => from + (q ? where : '');
    return { name, columns, types: schema.map(([,type]) => type),
      count: q => Number(db.exec('SELECT count(*)' + suffix(q), q ? [q] : [])[0].values[0][0]),
      page(q, start, size, col) {
        const cols = columns.slice(col, col + width);
        if (!cols.length) return [];
        // Keep large binary values inside SQLite. Only the byte count belongs in a data cell.
        const projected = cols.map(col => {
          const id = quote(col);
          return "CASE typeof(" + id + ") WHEN 'blob' THEN '[' || length(" + id + ") || '" + (zh ? " 字节]" : " bytes]") + "' ELSE " + id + " END";
        });
        const stmt = db.prepare('SELECT ' + projected.join(',') + suffix(q) + ' LIMIT ? OFFSET ?');
        try {
          stmt.bind(q ? [q, size, start] : [size, start]);
          const rows = [];
          while (stmt.step()) rows.push(stmt.get(null, { useBigInt: true }).map(clip));
          return rows;
        } finally { stmt.free(); }
      } };
  });
}

const tables = openTables();
// Queries execute serially. Keep only the active filter's indices and counts.
let previousQuery, matches = new Map();
async function match(table, q) {
  if (matches.has(table)) return matches.get(table);
  let result;
  if (table.count) result = { count: table.count(q) };
  else if (!q) result = { count: table.total };
  else {
    const indices = [];
    const needle = q.toLowerCase();
    for (let i = 0; i < table.total; i += 1024) {
      const end = Math.min(table.total, i + 1024);
      const batch = table.read && await table.read(i, end);
      for (let r = i; r < end; r++) {
        const row = batch ? batch[r-i] : table.row(r);
        if (row.some(value => display(value)?.toLowerCase().includes(needle))) indices.push(r);
      }
    }
    result = { count: indices.length, indices };
  }
  matches.set(table, result);
  return result;
}

async function query(req) {
  const all = await tables;
  const q = req.query;
  if (previousQuery !== q) { previousQuery = q; matches.clear(); }
  let available = all.map((table, id) => ({ name: table.name, id }));
  if (kind === 'sqlite' && req.full && q) {
    for (const item of available) item.count = (await match(all[item.id], q)).count;
    available = available.filter(item => item.count);
  }
  const id = available.some(item => item.id === req.table) ? req.table : available[0]?.id;
  const table = all[id];
  if (!table) return { available, total: 0, columns: [], rows: [], start: 0, column: 0, width: 0 };
  const { count, indices } = await match(table, q);
  const start = Math.min(req.start, Math.max(0, Math.floor((count - 1) / req.size) * req.size));
  const column = Math.min(req.column, Math.max(0, Math.floor((table.columns.length - 1) / width) * width));
  const length = Math.min(req.size, count - start);
  const positions = Array.from({ length }, (_, i) => indices ? indices[start+i] : start+i);
  let rows;
  if (table.page) rows = table.page(q, start, length, column);
  else {
    rows = [];
    for (let i = 0; i < length;) {
      let end = i + 1;
      while (end < length && positions[end] === positions[end-1] + 1) end++;
      const batch = table.read && await table.read(positions[i], positions[end-1] + 1);
      for (let r = i; r < end; r++) {
        const values = batch ? batch[r-i] : table.row(positions[r]);
        rows.push(values.slice(column, column + width).map(clip));
      }
      i = end;
    }
  }
  return { available, table: id, total: count, start, column, width: table.columns.length,
    columns: table.columns.slice(column, column + width), types: table.types?.slice(column, column + width), rows,
    numbers: positions.map(i => table.rowNumber ? table.rowNumber(i) : i + 1) };
}
tables.then(() => parentPort.on('message', async req => {
  try { parentPort.postMessage({ result: await query(req) }); }
  catch (error) { parentPort.postMessage({ error: String(error.message || error) }); }
}), error => parentPort.postMessage({ fatal: String(error.message || error) }));
