const assert = require('node:assert/strict');
const { test } = require('node:test');
const { scanDirectory, ScanCancelled, createExcludeMatcher, sortedChildren } = require('../dist/scanner');
const { formatSize, formatPercent } = require('../dist/format');

function fixture({ directories = {}, files = {}, failures = [], delay = 0 } = {}) {
  let active = 0;
  let maximum = 0;
  const calls = [];
  async function operation(path, action) {
    calls.push(path);
    active++;
    maximum = Math.max(maximum, active);
    try {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (failures.includes(path)) throw new Error(`Access denied: ${path}`);
      return action();
    } finally { active--; }
  }
  return {
    calls,
    maximum: () => maximum,
    fs: {
      readDirectory: path => operation(path, () => directories[path] ?? []),
      stat: path => operation(path, () => {
        if (!(path in files)) throw new Error('File disappeared');
        return typeof files[path] === 'number' ? { type: 1, size: files[path] } : files[path];
      })
    }
  };
}

test('aggregates nested logical sizes, empty folders, hidden files, and counts', async () => {
  const data = fixture({
    directories: { '': [['a.txt', 1], ['src', 2], ['empty', 2], ['.env', 1]], src: [['b.bin', 1]] },
    files: { 'a.txt': 10, 'src/b.bin': 2048, '.env': 7 }
  });
  const result = await scanDirectory(data.fs, 'project');
  assert.equal(result.size, 2065);
  assert.equal(result.files, 3);
  assert.equal(result.folders, 2);
  assert.equal(result.children.find(node => node.name === 'src').size, 2048);
  assert.equal(result.children.find(node => node.name === 'empty').size, 0);
  assert.equal(result.errors, 0);
});

test('prunes .git by default but includes node_modules', async () => {
  const data = fixture({ directories: { '': [['.git', 2], ['node_modules', 2]], node_modules: [['lib.js', 1]] }, files: { 'node_modules/lib.js': 20 } });
  const result = await scanDirectory(data.fs, 'project');
  assert.equal(result.size, 20);
  assert.deepEqual(result.children.map(node => node.name), ['node_modules']);
  assert.ok(!data.calls.includes('.git'));
});

test('supports nested and anchored globs and prunes subtree patterns', async () => {
  const data = fixture({ directories: { '': [['cache', 2], ['src', 2]], src: [['a.log', 1], ['ok.ts', 1]] }, files: { 'src/ok.ts': 14, 'src/a.log': 90 } });
  const result = await scanDirectory(data.fs, 'project', { exclude: ['cache/**', '**/*.log'] });
  assert.equal(result.size, 14);
  assert.ok(!data.calls.includes('cache'));
  assert.ok(!data.calls.includes('src/a.log'));
  const excluded = createExcludeMatcher(['**/.git', './build/**', 'node_modules', 'cache\\**']);
  for (const path of ['a/.git', '.git/objects/ab', 'build', 'build/output.js', 'a/node_modules/lib.js', 'cache/a']) assert.ok(excluded(path), path);
  assert.equal(excluded('src/build/file.js'), false);
});

test('skips directory links, file links, and unsupported entries without traversing them', async () => {
  const data = fixture({ directories: { '': [['loop', 66], ['link', 65], ['socket', 0], ['ok', 1]] }, files: { ok: 12 } });
  const result = await scanDirectory(data.fs, 'project');
  assert.equal(result.size, 12);
  assert.equal(result.skipped, 3);
  assert.equal(result.files, 1);
  assert.deepEqual(data.calls.sort(), ['', 'ok']);
});

test('keeps partial totals and propagates permission and deleted-file failures', async () => {
  const data = fixture({ directories: { '': [['private', 2], ['deleted', 1], ['ok', 1]] }, files: { ok: 42 }, failures: ['private'] });
  const result = await scanDirectory(data.fs, 'project');
  assert.equal(result.size, 42);
  assert.equal(result.errors, 2);
  assert.equal(result.files, 1);
  assert.match(result.children.find(node => node.name === 'private').error, /Access denied/);
});

test('reports root enumeration failures instead of successful zero size', async () => {
  const result = await scanDirectory(fixture({ failures: [''] }).fs, 'project');
  assert.equal(result.errors, 1);
  assert.match(result.error, /Access denied/);
});

test('respects bounded concurrency while running operations in parallel', async () => {
  const names = Array.from({ length: 40 }, (_, i) => `file${i}`);
  const data = fixture({ directories: { '': names.map(name => [name, 1]) }, files: Object.fromEntries(names.map(name => [name, 1])), delay: 2 });
  const result = await scanDirectory(data.fs, 'project', { concurrency: 4 });
  assert.equal(result.size, 40);
  assert.equal(data.maximum(), 4);
});

test('cancels a scan and does not return partial results as complete', async () => {
  const data = fixture({ directories: { '': [['one', 1], ['two', 1]] }, files: { one: 1, two: 2 } });
  let cancelled = false;
  await assert.rejects(scanDirectory(data.fs, 'project', { isCancelled: () => cancelled, onProgress: () => { cancelled = true; } }), ScanCancelled);
  assert.deepEqual(data.calls, ['']);
});

test('handles file types changing while scanning', async () => {
  const data = fixture({ directories: { '': [['link-now', 1], ['directory-now', 1]] }, files: { 'link-now': { type: 65, size: 99 }, 'directory-now': { type: 2, size: 10 } } });
  const result = await scanDirectory(data.fs, 'project');
  assert.equal(result.size, 0);
  assert.equal(result.skipped, 1);
  assert.equal(result.errors, 1);
});

test('scans deep folder trees without recursive stack overflow', async () => {
  const fs = {
    readDirectory: async path => path.split('/').filter(Boolean).length < 500 ? [['d', 2]] : [['end', 1]],
    stat: async () => ({ type: 1, size: 7 })
  };
  const result = await scanDirectory(fs, 'deep', { exclude: [] });
  assert.equal(result.size, 7);
  assert.equal(result.folders, 500);
});

test('sorts by descending size or natural filename without mutating the tree', () => {
  const nodes = [{ name: 'file10', size: 2 }, { name: 'file2', size: 2 }, { name: 'large', size: 10 }];
  assert.deepEqual(sortedChildren(nodes, 'size').map(node => node.name), ['large', 'file2', 'file10']);
  assert.deepEqual(sortedChildren(nodes, 'name').map(node => node.name), ['file2', 'file10', 'large']);
  assert.equal(nodes[0].name, 'file10');
});

test('formats exact bytes, binary and decimal units, large sizes, and tiny percentages', () => {
  assert.equal(formatSize(0), '0 B');
  assert.equal(formatSize(1023), '1023 B');
  assert.equal(formatSize(1024), '1 KiB');
  assert.equal(formatSize(1536), '1.5 KiB');
  assert.equal(formatSize(1e6, 'decimal'), '1 MB');
  assert.equal(formatSize(1024 ** 4), '1 TiB');
  assert.equal(formatSize(-1), '—');
  assert.equal(formatPercent(1, 10000), '<0.1%');
  assert.equal(formatPercent(1, 4), '25%');
  assert.equal(formatPercent(0, 0), '0%');
});
