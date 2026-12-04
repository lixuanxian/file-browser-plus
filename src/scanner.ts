import { Minimatch } from 'minimatch';

export const FileKind = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 } as const;
export type NodeKind = 'file' | 'directory' | 'link' | 'unknown';

export interface SizeNode {
  name: string;
  path: string;
  kind: NodeKind;
  size: number;
  files: number;
  folders: number;
  errors: number;
  skipped: number;
  error?: string;
  children: SizeNode[];
}

export interface FileSystem {
  readDirectory(path: string): PromiseLike<[string, number][]>;
  stat(path: string): PromiseLike<{ type: number; size: number }>;
}

export interface ScanOptions {
  exclude?: readonly string[];
  concurrency?: number;
  isCancelled?: () => boolean;
  onProgress?: (entries: number) => void;
  previous?: SizeNode;
  previousIndex?: ReadonlyMap<string, SizeNode>;
  dirtyPaths?: readonly string[];
}

export class ScanCancelled extends Error {
  constructor() { super('Scan cancelled'); }
}

export function createNode(name: string, path: string, type: number): SizeNode {
  const kind: NodeKind = type & FileKind.SymbolicLink ? 'link'
    : type & FileKind.Directory ? 'directory' : type & FileKind.File ? 'file' : 'unknown';
  return { name, path, kind, size: 0, files: 0, folders: 0, errors: 0, skipped: 0, children: [] };
}

export function createExcludeMatcher(patterns: readonly string[]): (path: string) => boolean {
  const matchers = patterns.filter(pattern => pattern.trim()).flatMap(pattern => {
    const normalized = pattern.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    const options = { dot: true, matchBase: !normalized.includes('/') && !pattern.startsWith('./'), nonegate: true, nocomment: true };
    const values = [new Minimatch(normalized, options)];
    // A subtree rule must also prune the directory itself.
    if (normalized.endsWith('/**')) values.push(new Minimatch(normalized.slice(0, -3), options));
    return values;
  });
  return path => {
    let candidate = path;
    while (candidate) {
      if (matchers.some(matcher => matcher.match(candidate))) return true;
      const slash = candidate.lastIndexOf('/');
      candidate = slash < 0 ? '' : candidate.slice(0, slash);
    }
    return false;
  };
}

/** Counts logical bytes without reading file contents or following symbolic links. */
export class DirectoryScan {
  readonly root: SizeNode;
  private readonly nodes: SizeNode[];
  private cursor = 0;
  private completed = 0;
  private complete = false;
  private running = false;

  constructor(private readonly fs: FileSystem, name: string, private readonly options: ScanOptions = {}) {
    this.root = createNode(name, '', FileKind.Directory);
    this.nodes = [this.root];
  }

  /** Stop scheduling on cancellation, drain in-flight I/O, then retain the checkpoint. */
  async run(control: Pick<ScanOptions, 'isCancelled' | 'onProgress'> = {}): Promise<SizeNode> {
    if (this.running) throw new Error('This scan is already running.');
    if (this.complete) return this.root;
    this.running = true;
    const { fs, options, nodes, root } = this;
    const isCancelled = control.isCancelled ?? options.isCancelled;
    const onProgress = control.onProgress ?? options.onProgress;
    const exclude = createExcludeMatcher(options.exclude ?? ['**/.git']);
    const concurrency = Math.max(1, Math.min(64, Math.floor(options.concurrency ?? 16) || 16));
    const previousIndex = new Map<string, SizeNode>();
    const previous = options.previousIndex ?? previousIndex;
    const dirty = new Set<string>();
    const changed = options.dirtyPaths ?? [''];
    // Build affected ancestor paths once; matching each file against every event is quadratic.
    for (const path of changed) {
      let ancestor = path;
      while (true) {
        dirty.add(ancestor);
        const slash = ancestor.lastIndexOf('/');
        if (slash < 0) break;
        ancestor = ancestor.slice(0, slash);
      }
    }
    if (options.previous && !options.previousIndex && !dirty.has('')) {
      const queue = [options.previous];
      for (let i = 0; i < queue.length; i++) {
        const node = queue[i]!;
        previousIndex.set(node.path, node);
        for (const child of node.children) queue.push(child);
      }
    }
    const changedSet = new Set(changed);
    const affected = (path: string) => {
      if (!path || dirty.has(path) || dirty.has('')) return true;
      let ancestor = path;
      while (ancestor.includes('/')) {
        ancestor = ancestor.slice(0, ancestor.lastIndexOf('/'));
        if (changedSet.has(ancestor)) return true;
      }
      return false;
    };

    async function visit(node: SizeNode): Promise<void> {
      try {
        if (node.kind === 'directory') {
          const entries = await fs.readDirectory(node.path);
          for (const [entryName, type] of entries) {
            const path = node.path ? `${node.path}/${entryName}` : entryName;
            if (exclude(path)) continue;
            const child = createNode(entryName, path, type);
            const cached = previous.get(path);
            if (cached && cached.kind === child.kind && !cached.errors && !affected(path)) node.children.push(cached);
            else { node.children.push(child); nodes.push(child); }
          }
        } else if (node.kind === 'file') {
          const stat = await fs.stat(node.path);
          if (stat.type & FileKind.SymbolicLink) {
            node.kind = 'link';
            node.skipped = 1;
          } else if (!(stat.type & FileKind.File)) {
            throw new Error('File type changed during scan; refresh to retry.');
          } else {
            node.size = Math.max(0, stat.size);
            node.files = 1;
          }
        } else {
          node.skipped = 1;
        }
      } catch (error) {
        if (error instanceof ScanCancelled) throw error;
        node.errors = 1;
        node.error = error instanceof Error ? error.message : String(error);
      }
    }
    try {
      let sinceYield = 0;
      while (this.cursor < nodes.length && !isCancelled?.()) {
        const batch: SizeNode[] = [];
        while (this.cursor < nodes.length && batch.length < concurrency) {
          batch.push(nodes[this.cursor++]!);
        }
        await Promise.all(batch.map(async node => {
          await visit(node);
          onProgress?.(++this.completed);
        }));
        sinceYield += batch.length;
        if (sinceYield >= 256) {
          sinceYield = 0;
          await new Promise<void>(resolve => setImmediate(resolve));
        }
      }
      if (isCancelled?.()) throw new ScanCancelled();
      // Every descendant occurs after its parent, so reverse order computes totals safely.
      for (let i = nodes.length - 1; i >= 0; i--) {
        const node = nodes[i]!;
        for (const child of node.children) {
          node.size += child.size;
          node.files += child.files;
          node.folders += child.folders + (child.kind === 'directory' ? 1 : 0);
          node.errors += child.errors;
          node.skipped += child.skipped;
        }
      }
      this.complete = true;
      return root;
    } finally { this.running = false; }
  }
}

/** Counts logical bytes without reading file contents or following symbolic links. */
export function scanDirectory(fs: FileSystem, name: string, options: ScanOptions = {}): Promise<SizeNode> {
  return new DirectoryScan(fs, name, options).run();
}

export function sortedChildren(nodes: readonly SizeNode[], sortBy: string): SizeNode[] {
  return [...nodes].sort((a, b) => (sortBy === 'name' ? Number(b.kind === 'directory') - Number(a.kind === 'directory') : b.size - a.size)
    || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}
