import { sortedChildren, type SizeNode } from './scanner';

export type UnitSystem = 'binary' | 'decimal';

export function formatSize(bytes: number, unitSystem: UnitSystem = 'binary'): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes === 0) return '0 B';
  const base = unitSystem === 'decimal' ? 1000 : 1024;
  const units = unitSystem === 'decimal' ? ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
    : ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(base)));
  const value = bytes / base ** exponent;
  return `${exponent === 0 ? value : Number(value.toFixed(2))} ${units[exponent]}`;
}

export function formatPercent(bytes: number, total: number): string {
  if (total <= 0 || bytes <= 0) return '0%';
  const percent = bytes / total * 100;
  return percent < 0.1 ? '<0.1%' : `${Number(percent.toFixed(1))}%`;
}

/** Make filesystem names safe to display in a terminal without interpreting controls. */
export function terminalText(value: string): string {
  return value.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,
    character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

export interface TreeFormatOptions {
  unitSystem?: UnitSystem;
  sortBy?: string;
  maxDepth?: number;
  maxEntries?: number;
}

export function parseTreeLevel(input: string): number | undefined {
  const trimmed = input.trim();
  const value = Number(trimmed);
  return /^\d+$/.test(trimmed) && Number.isInteger(value) && value >= 1 && value <= 20 ? value : undefined;
}

export interface FormattedTree {
  lines: string[];
  hiddenByDepth: boolean;
  truncated: boolean;
}

/** Render a bounded tree iteratively so very deep folders cannot overflow the stack. */
export function formatSizeTree(root: SizeNode, options: TreeFormatOptions = {}): FormattedTree {
  const maxDepth = Math.max(1, Math.min(20, Math.floor(options.maxDepth ?? 2) || 2));
  const maxEntries = Math.max(1, Math.min(10000, Math.floor(options.maxEntries ?? 500) || 500));
  const lines: string[] = [];
  let hiddenByDepth = false;
  const stack = [{ node: root, prefix: '', last: true, depth: 0 }];
  while (stack.length && lines.length < maxEntries) {
    const { node, prefix, last, depth } = stack.pop()!;
    const branch = depth === 0 ? '' : last ? '└── ' : '├── ';
    const size = node.error ? '?' : node.kind === 'link' || node.kind === 'unknown' ? '—'
      : formatSize(node.size, options.unitSystem);
    const suffix = node.kind === 'directory' ? '/' : node.kind === 'link' ? ' -> [skipped]' : '';
    const warning = node.errors ? ' [!]' : '';
    const collapsed = depth >= maxDepth && node.children.length > 0;
    lines.push(`${size.padStart(12)}  ${prefix}${branch}${terminalText(node.name)}${suffix}${warning}${collapsed ? ' […]' : ''}`);
    if (collapsed) { hiddenByDepth = true; continue; }
    const children = sortedChildren(node.children, options.sortBy ?? 'size');
    const childPrefix = depth === 0 ? '' : `${prefix}${last ? '    ' : '│   '}`;
    // Only stack entries that could fit in the remaining output budget.
    const count = Math.min(children.length, maxEntries - lines.length);
    if (count < children.length) {
      // A sentinel beyond the printable budget records the omitted siblings.
      stack.push({ node: children[count]!, prefix: childPrefix, last: false, depth: depth + 1 });
    }
    for (let i = count - 1; i >= 0; i--) {
      stack.push({ node: children[i]!, prefix: childPrefix, last: i === children.length - 1, depth: depth + 1 });
    }
  }
  return { lines, hiddenByDepth, truncated: stack.length > 0 };
}
