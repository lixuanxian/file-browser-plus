const assert = require('node:assert/strict');
const { test } = require('node:test');
const { formatSizeTree, parseTreeLevel, terminalText } = require('../dist/format');

function node(name, size, children = [], extra = {}) {
  return { name, path: name, kind: children.length ? 'directory' : 'file', size, files: 1, folders: 0,
    errors: 0, skipped: 0, children, ...extra };
}

test('terminal tree prints sizes, hierarchy, and largest children first', () => {
  const root = node('project', 2060, [node('small.txt', 12), node('src', 2048, [node('large.bin', 2048)])]);
  const result = formatSizeTree(root);
  assert.deepEqual(result.lines, [
    '    2.01 KiB  project/',
    '       2 KiB  ├── src/',
    '       2 KiB  │   └── large.bin',
    '        12 B  └── small.txt'
  ]);
  assert.equal(result.truncated, false);
  assert.equal(result.hiddenByDepth, false);
});

test('depth limits hide children without changing folder totals', () => {
  const root = node('root', 42, [node('child', 42, [node('nested', 42)])]);
  const result = formatSizeTree(root, { maxDepth: 1 });
  assert.equal(result.lines.length, 2);
  assert.match(result.lines[1], /42 B.*child\/ \[…\]/);
  assert.equal(result.hiddenByDepth, true);
  assert.equal(result.truncated, false);
  assert.equal(root.size, 42);
});

test('default Level is 2 and stops before the third descendant level', () => {
  const root = node('root', 42, [node('one', 42, [node('two', 42, [node('three', 42)])])]);
  const result = formatSizeTree(root);
  assert.match(result.lines.join('\n'), /two\/ \[…\]/);
  assert.ok(!result.lines.join('\n').includes('three'));
});

test('Level input accepts only whole depths from 1 to 20', () => {
  for (const [input, expected] of [['1', 1], ['2', 2], [' 20 ', 20]]) assert.equal(parseTreeLevel(input), expected);
  for (const input of ['', ' ', '0', '-1', '21', '2.5', '2a', '1e1', 'Infinity']) assert.equal(parseTreeLevel(input), undefined, input);
});

test('entry limits bound total output and accurately report truncation', () => {
  const root = node('root', 10, Array.from({ length: 100 }, (_, i) => node(`file${i}`, 1)));
  assert.equal(formatSizeTree(root, { maxEntries: 10 }).lines.length, 10);
  assert.equal(formatSizeTree(root, { maxEntries: 10 }).truncated, true);
  assert.equal(formatSizeTree(root, { maxEntries: 101 }).truncated, false);
  const deep = node('root', 1, [node('a', 1, [node('b', 1)]), node('z', 0)]);
  assert.equal(formatSizeTree(deep, { maxEntries: 3 }).truncated, true);
});

test('unavailable, link, and unsupported entries do not appear as measured zero bytes', () => {
  const root = node('root', 0, [node('bad', 0, [], { error: 'Denied', errors: 1 }),
    node('loop', 0, [], { kind: 'link' }), node('socket', 0, [], { kind: 'unknown' })], { errors: 1 });
  const result = formatSizeTree(root).lines.join('\n');
  assert.match(result, /\? .*bad \[!\]/);
  assert.match(result, /— .*loop -> \[skipped\]/);
  assert.match(result, /— .*socket/);
});

test('filenames cannot inject terminal escapes, line breaks, or bidi controls', () => {
  const unsafe = '中文\x1b[2J\r\n\u202e.txt';
  assert.equal(terminalText(unsafe), '中文\\u001b[2J\\u000d\\u000a\\u202e.txt');
  const tree = formatSizeTree(node(unsafe, 1)).lines[0];
  assert.ok(!/[\x00-\x1f\u202e]/.test(tree));
  assert.match(tree, /中文/);
});

test('terminal tree respects decimal units and natural name ordering', () => {
  const root = node('root', 2000, [node('file10', 1000), node('file2', 1000)]);
  const result = formatSizeTree(root, { unitSystem: 'decimal', sortBy: 'name' });
  assert.match(result.lines[0], /2 KB/);
  assert.match(result.lines[1], /file2/);
  assert.match(result.lines[2], /file10/);
});
