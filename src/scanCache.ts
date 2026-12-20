import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import type { SizeNode } from './scanner';

const compress = promisify(gzip);
const decompress = promisify(gunzip);
export const CACHE_FRESH_MS = 5 * 60_000;
export const CACHE_TTL_MS = 24 * 60 * 60_000;
const CACHE_KEY = 'fileBrowserPlus.projectStatistics.v1';
const MAX_PROJECTS = 5;
const MAX_BYTES = 24 * 1024 * 1024;
const MAX_NODES = 200_000;

type Row = [parent: number, name: string, kind: SizeNode['kind'], size: number, files: number,
  folders: number, errors: number, skipped: number, error: string | null];
export interface CachedFolder {
  uri: string;
  fingerprint: string;
  updated: number;
  validated: number;
  root: SizeNode;
}
interface StoredFolder extends Omit<CachedFolder, 'root'> { rows: Row[]; }
interface ProjectRecord { key: string; used: number; saved: number; data: string; }
export interface CacheState {
  get<T>(key: string, fallback: T): T;
  update(key: string, value: unknown): PromiseLike<void>;
}

/** Flat trees avoid JSON recursion limits; compression keeps extension state bounded. */
function flatten(root: SizeNode): Row[] {
  // Complete scans already know their counts. Avoid building a second large tree
  // just to discover it cannot fit in the persistent cache.
  if (root.files + root.folders + root.skipped >= MAX_NODES) throw new Error('Statistics cache node limit exceeded.');
  const directories: { node: SizeNode; index: number }[] = [];
  const rows: Row[] = [];
  function append(node: SizeNode, parent: number): void {
    if (rows.length >= MAX_NODES) throw new Error('Statistics cache node limit exceeded.');
    if (node.children.length) directories.push({ node, index: rows.length });
    rows.push([parent, node.name, node.kind, node.size, node.files, node.folders, node.errors, node.skipped, node.error ?? null]);
  }
  append(root, -1);
  for (const { node, index } of directories) {
    for (const child of node.children) append(child, index);
  }
  return rows;
}

function inflate(rows: Row[]): SizeNode {
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_NODES) throw new Error('Invalid statistics cache.');
  const nodes: SizeNode[] = [];
  for (const [i, row] of rows.entries()) {
    if (!Array.isArray(row) || row.length !== 9) throw new Error('Invalid cache row.');
    const [parent, name, kind, size, files, folders, errors, skipped, error] = row;
    if (!Number.isInteger(parent) || (i === 0 ? parent !== -1 : parent < 0 || parent >= i)
      || typeof name !== 'string' || (i > 0 && (!name || /[/\\]/.test(name) || name === '.' || name === '..'))
      || !['directory', 'file', 'link', 'unknown'].includes(kind)
      || ![size, files, folders, errors, skipped].every(value => Number.isFinite(value) && value >= 0)
      || (error !== null && typeof error !== 'string')) throw new Error('Invalid cache values.');
    const owner = nodes[parent];
    if (i > 0 && owner?.kind !== 'directory') throw new Error('Invalid cache parent.');
    const node: SizeNode = { name, path: owner ? (owner.path ? `${owner.path}/${name}` : name) : '',
      kind, size, files, folders, errors, skipped, children: [] };
    if (error !== null) node.error = error;
    nodes.push(node);
    owner?.children.push(node);
  }
  if (nodes[0]!.kind !== 'directory') throw new Error('Invalid cache root.');
  return nodes[0]!;
}

export class ProjectScanCache {
  private writes = Promise.resolve();
  constructor(private readonly state: CacheState, private readonly now = Date.now) {}

  private records(): ProjectRecord[] {
    const values = this.state.get<ProjectRecord[]>(CACHE_KEY, []);
    if (!Array.isArray(values)) return [];
    return values.filter(record => record && typeof record.key === 'string' && typeof record.data === 'string'
      && record.data.length <= MAX_BYTES && Number.isFinite(record.used) && Number.isFinite(record.saved)
      && record.saved <= this.now() && this.now() - record.saved < CACHE_TTL_MS)
      .sort((a, b) => b.used - a.used).slice(0, MAX_PROJECTS);
  }

  private enqueue(action: () => Promise<void>): Promise<void> {
    const result = this.writes.then(action);
    this.writes = result.catch(() => {});
    return result;
  }

  load(key: string): Promise<CachedFolder[]> {
    let folders: CachedFolder[] = [];
    return this.enqueue(async () => {
      const records = this.records();
      const record = records.find(value => value.key === key);
      if (record) {
        try {
          const bytes = await decompress(Buffer.from(record.data, 'base64'), { maxOutputLength: MAX_BYTES });
          const stored: StoredFolder[] = JSON.parse(bytes.toString('utf8'));
          if (!Array.isArray(stored)) throw new Error('Invalid cached project.');
          folders = stored.map(folder => {
            if (typeof folder.uri !== 'string' || typeof folder.fingerprint !== 'string'
              || !Number.isFinite(folder.updated) || !Number.isFinite(folder.validated)
              || folder.validated > this.now() || this.now() - folder.validated >= CACHE_TTL_MS) throw new Error('Expired cached folder.');
            return { uri: folder.uri, fingerprint: folder.fingerprint, updated: folder.updated,
              validated: folder.validated, root: inflate(folder.rows) };
          });
          record.used = this.now();
        } catch { records.splice(records.indexOf(record), 1); }
      }
      await this.state.update(CACHE_KEY, records.sort((a, b) => b.used - a.used));
    }).then(() => folders);
  }

  save(key: string, folders: CachedFolder[]): Promise<void> {
    // Snapshot before asynchronous compression so later scans cannot alter the payload.
    let json: string;
    try {
      json = JSON.stringify(folders.map(({ root, ...folder }) => ({ ...folder, rows: flatten(root) })));
      if (Buffer.byteLength(json) > MAX_BYTES) return this.invalidate(key);
    } catch { return this.invalidate(key); }
    return this.enqueue(async () => {
      const data = (await compress(json, { level: 1 })).toString('base64');
      const records = this.records().filter(record => record.key !== key);
      records.unshift({ key, data, saved: this.now(), used: this.now() });
      let bytes = 0;
      await this.state.update(CACHE_KEY, records.slice(0, MAX_PROJECTS).filter(record => {
        bytes += record.data.length;
        return bytes <= MAX_BYTES;
      }));
    });
  }

  invalidate(key: string): Promise<void> {
    return this.enqueue(async () => {
      await this.state.update(CACHE_KEY, this.records().filter(record => record.key !== key));
    });
  }
}
