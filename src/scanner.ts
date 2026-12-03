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
export async function scanDirectory(fs: FileSystem, name: string, options: ScanOptions = {}): Promise<SizeNode> {
  const root = createNode(name, '', FileKind.Directory);
  const exclude = createExcludeMatcher(options.exclude ?? ['**/.git']);
  const concurrency = Math.max(1, Math.min(64, Math.floor(options.concurrency ?? 16) || 16));
  const nodes = [root];
  let cursor = 0;
  let active = 0;
  let completed = 0;
  let settled = false;

  const checkCancelled = () => {
    if (options.isCancelled?.()) throw new ScanCancelled();
  };

  async function visit(node: SizeNode): Promise<void> {
    checkCancelled();
    try {
      if (node.kind === 'directory') {
        const entries = await fs.readDirectory(node.path);
        checkCancelled();
        for (const [entryName, type] of entries) {
          const path = node.path ? `${node.path}/${entryName}` : entryName;
          if (exclude(path)) continue;
          const child = createNode(entryName, path, type);
          node.children.push(child);
          nodes.push(child);
        }
      } else if (node.kind === 'file') {
        const stat = await fs.stat(node.path);
        checkCancelled();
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
    options.onProgress?.(++completed);
  }

  await new Promise<void>((resolve, reject) => {
    function pump(): void {
      if (settled) return;
      if (options.isCancelled?.()) {
        settled = true;
        reject(new ScanCancelled());
        return;
      }
      while (active < concurrency && cursor < nodes.length) {
        const node = nodes[cursor++]!;
        active++;
        void visit(node).then(() => {
          active--;
          pump();
        }, error => {
          if (!settled) { settled = true; reject(error); }
        });
      }
      if (active === 0 && cursor === nodes.length) {
        settled = true;
        resolve();
      }
    }
    pump();
  });

  checkCancelled();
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
  return root;
}

export function sortedChildren(nodes: readonly SizeNode[], sortBy: string): SizeNode[] {
  return [...nodes].sort((a, b) => (sortBy === 'name' ? Number(b.kind === 'directory') - Number(a.kind === 'directory') : b.size - a.size)
    || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}
