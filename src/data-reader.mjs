import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'csv-parse/sync';
import initSqlJs from 'sql.js';
import { parquetMetadata, parquetSchema, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import { escapeHtml as e } from './html';

const rowsLimit = 100;
const columnsLimit = 40;
const tablesLimit = 24;
function cell(value) {
  if (value === null || value === undefined) return '<span class="note">NULL</span>';
  if (ArrayBuffer.isView(value)) return e('[' + value.byteLength + ' bytes]');
  const text = value instanceof Date ? value.toISOString() : typeof value === 'object' ?
    JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? String(item) : item) : String(value);
  return e(text.length > 300 ? text.slice(0, 300) + '…' : text);
}
function table(columns, rows, types = []) {
  return '<div class="scroll"><table><thead><tr>' + columns.map((c,i) => '<th scope="col">' + e(c) + (types[i] ? '<small class="column-type">' + e(types[i]) + '</small>' : '') + '</th>').join('') +
    '</tr></thead><tbody>' + rows.map(row => '<tr>' + columns.map((_, i) => '<td>' + cell(row[i]) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
}
function note(zh) {
  return '<p class="note">' + (zh ? '每张表最多预览 100 行、40 列。' : 'Previewing up to 100 rows and 40 columns per table.') + '</p>';
}

export async function renderData(bytes, kind, ext, zh) {
  if (kind === 'delimited') {
    const source = new TextDecoder(bytes[0] === 255 ? 'utf-16le' : bytes[0] === 254 ? 'utf-16be' : 'utf-8').decode(bytes);
    const records = parse(source, { delimiter: ext === 'tsv' ? '\t' : ',', bom: true, skip_empty_lines: true,
      relax_column_count: true, to: rowsLimit + 1, max_record_size: 512 * 1024 });
    if (!records.length) return '<p>' + (zh ? '空表格' : 'Empty table') + '</p>';
    const width = Math.min(columnsLimit, Math.max(...records.map(row => row.length)));
    const header = records.shift();
    const columns = Array.from({length: width}, (_, i) => header[i] || (zh ? '列 ' : 'Column ') + (i + 1));
    return note(zh) + table(columns, records);
  }
  if (kind === 'parquet') {
    const file = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const metadata = parquetMetadata(file);
    const fields = parquetSchema(metadata).children.slice(0,columnsLimit);
    const columns = fields.map(c => c.element.name);
    const types = fields.map(c => c.element.logical_type?.type || c.element.converted_type || c.element.type || 'STRUCT');
    const count = Number(metadata.num_rows);
    if (metadata.row_groups.some(group => Number(group.total_byte_size) > 192 * 1024 * 1024)) {
      throw new Error('The Parquet row groups exceed the preview memory limit.');
    }
    const data = count ? await parquetReadObjects({ file, metadata, compressors, columns, rowStart: 0, rowEnd: Math.min(rowsLimit, count) }) : [];
    return '<p>' + e(metadata.num_rows.toString()) + (zh ? ' 行' : ' rows') + '</p>' + note(zh) + table(columns, data.map(row => columns.map(c => row[c])),types);
  }
  const SQL = await initSqlJs({ wasmBinary: readFileSync(join(__dirname, 'sql-wasm.wasm')) });
  const db = new SQL.Database(bytes);
  try {
    db.run('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
    // Only ordinary tables are selected. Identifiers originate from SQLite and are quoted again.
    const names = db.exec("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name LIMIT 25")[0]?.values.flat() ?? [];
    if (!names.length) return '<p>' + (zh ? '没有用户数据表。' : 'No user tables.') + '</p>';
    const sections = [note(zh)];
    if (names.length > tablesLimit) sections.push('<p>' + (zh ? '显示前 24 张表。' : 'Showing the first 24 tables.') + '</p>');
    const quote = name => '"' + name.replace(/"/g, '""') + '"';
    for (const [i, name] of names.slice(0, tablesLimit).entries()) {
      // Hidden and generated columns are excluded to avoid evaluating stored expressions.
      const schema = db.exec('SELECT name, type FROM pragma_table_xinfo(?) WHERE hidden=0 ORDER BY cid LIMIT 40', [name])[0]?.values ?? [];
      const fields = schema.map(([field]) => field);
      if (!fields.length) continue;
      const stmt = db.prepare('SELECT ' + fields.map(quote).join(',') + ' FROM ' + quote(name) + ' LIMIT 100');
      try {
        const rows = [];
        while (stmt.step()) rows.push(stmt.get(null, { useBigInt: true }));
        sections.push('<details' + (i === 0 ? ' open' : '') + '><summary>' + e(name) + '</summary>' + table(fields, rows,schema.map(([,type]) => type)) + '</details>');
      } finally { stmt.free(); }
    }
    return sections.join('');
  } finally { db.close(); }
}
