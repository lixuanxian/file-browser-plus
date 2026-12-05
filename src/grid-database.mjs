import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import initSqlJs from 'sql.js';

let wasm;

function nativeSqlite() {
  try {
    const sqlite = process.getBuiltinModule?.('node:sqlite');
    // Older experimental builds lack read-only connections or scalar functions.
    if (typeof sqlite?.DatabaseSync?.prototype.function === 'function') return sqlite;
  } catch { /* Electron builds may omit the native binding. */ }
}

// An empty filename gives native SQLite a private temporary database for imported rows.
// Provider-backed databases and older extension hosts use the bundled WASM reader.
export async function openDatabase({ filePath, bytes, maximum, zh } = {}) {
  const native = !bytes && nativeSqlite();
  if (native) {
    const db = new native.DatabaseSync(filePath ?? '', { readOnly: !!filePath, allowExtension: false });
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA cache_size=-4096');
    return {
      exec: sql => db.exec(sql),
      close: () => db.close(),
      select(sql, params) {
        const stmt = db.prepare(sql);
        stmt.setReadBigInts(true);
        stmt.setReturnArrays?.(true);
        const rows = params ? stmt.all(params) : stmt.all();
        return stmt.setReturnArrays ? rows : rows.map(Object.values);
      },
      writer(sql) {
        const stmt = db.prepare(sql);
        return { insert: (...values) => stmt.run(...values), free() {} };
      },
      scalar: (name, fn) => db.function(name, fn)
    };
  }
  wasm ??= initSqlJs({ wasmBinary: readFileSync(join(__dirname, 'sql-wasm.wasm')) });
  const SQL = await wasm;
  if (filePath) {
    bytes = readFileSync(filePath);
    if (bytes.length > maximum) throw Error(zh ? '文件已增大。请重新打开预览。' : 'The file has grown. Reopen the preview.');
  }
  const db = new SQL.Database(bytes);
  return {
    exec: sql => db.run(sql),
    close: () => db.close(),
    select(sql, params) {
      const stmt = db.prepare(sql, params);
      try {
        const rows = [];
        while (stmt.step()) rows.push(stmt.get(null, { useBigInt: true }));
        return rows;
      } finally { stmt.free(); }
    },
    writer(sql) {
      const stmt = db.prepare(sql);
      return { insert: (...values) => stmt.run(values), free: () => stmt.free() };
    },
    scalar: (name, fn) => db.create_function(name, fn)
  };
}

export async function indexRows(load) {
  const db = await openDatabase();
  try {
    db.exec('CREATE TABLE data (row_number INTEGER PRIMARY KEY, cells TEXT NOT NULL); BEGIN');
    const writer = db.writer('INSERT INTO data VALUES (?, ?)');
    try { await load((number, cells) => writer.insert(number, JSON.stringify(cells))); }
    finally { writer.free(); }
    db.exec('COMMIT');
    db.scalar('row_matches', (json, needle) => Number(JSON.parse(json).some(cell => cell?.toLowerCase().includes(needle))));
    const from = q => ' FROM data' + (q ? ' WHERE row_matches(cells, :query)' : '');
    const params = q => q ? { ':query': q.toLowerCase() } : {};
    return {
      close: db.close,
      count: q => Number(db.select('SELECT count(*)' + from(q), params(q))[0][0]),
      page(q, start, size, column, width) {
        const page = db.select('SELECT row_number, cells' + from(q) + ' ORDER BY row_number LIMIT :size OFFSET :start',
          { ...params(q), ':size': size, ':start': start });
        return { numbers: page.map(row => Number(row[0])), rows: page.map(row => JSON.parse(row[1]).slice(column, column + width)) };
      }
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
