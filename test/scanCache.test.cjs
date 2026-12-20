const assert = require('node:assert/strict');
const { test } = require('node:test');
const { gzipSync } = require('node:zlib');
const { ProjectScanCache, CACHE_FRESH_MS, CACHE_TTL_MS } = require('../dist/scanCache');
const { createNode } = require('../dist/scanner');

function fixture() {
  const values = new Map();
  let time = 100000;
  const state = { get: (key, fallback) => structuredClone(values.get(key) ?? fallback),
    update: async (key, value) => { values.set(key, structuredClone(value)); } };
  return { state, values, tick: ms => { time += ms; }, now: () => time,
    folders: () => [{ uri: 'file:///project', fingerprint: '["**/.git"]',
      updated: time, validated: time, root: createNode('project', '', 2) }] };
}

test('cached trees survive reload and preserve deep descendants, errors, and exact totals', async () => {
  const f = fixture();
  const folders = f.folders();
  let parent = folders[0].root;
  parent.size = 42;
  for (let i = 0; i < 5000; i++) {
    const child = createNode('d', '', 2);
    parent.children.push(child);
    parent = child;
  }
  parent.error = 'Access denied';
  parent.errors = 1;
  await new ProjectScanCache(f.state, f.now).save('project', folders);
  const [restored] = await new ProjectScanCache(f.state, f.now).load('project');
  assert.equal(restored.root.size, 42);
  parent = restored.root;
  for (let i = 0; i < 5000; i++) parent = parent.children[0];
  assert.equal(parent.path.split('/').length, 5000);
  assert.equal(parent.error, 'Access denied');
  assert.equal(parent.errors, 1);
});

test('cache retains only five projects and reading a project updates its LRU position', async () => {
  const f = fixture();
  const cache = new ProjectScanCache(f.state, f.now);
  for (let i = 0; i < 5; i++) { await cache.save(`p${i}`, f.folders()); f.tick(1); }
  assert.equal((await cache.load('p0')).length, 1);
  f.tick(1);
  await cache.save('p5', f.folders());
  assert.deepEqual(await cache.load('p1'), []);
  for (const key of ['p0', 'p2', 'p3', 'p4', 'p5']) assert.equal((await cache.load(key)).length, 1, key);
  assert.equal([...f.values.values()][0].length, 5);
});

test('freshness is separate from expiry; reading does not extend the 24-hour lifetime', async () => {
  const f = fixture();
  const cache = new ProjectScanCache(f.state, f.now);
  await cache.save('p', f.folders());
  f.tick(CACHE_FRESH_MS + 1);
  assert.equal((await cache.load('p')).length, 1, 'Stale results can be displayed during validation');
  f.tick(CACHE_TTL_MS - CACHE_FRESH_MS);
  assert.deepEqual(await cache.load('p'), []);
  assert.deepEqual([...f.values.values()][0], [], 'Expired data is removed from persisted state');
});

test('invalidation is serialized after pending writes and saving snapshots mutable trees', async () => {
  const f = fixture();
  const cache = new ProjectScanCache(f.state, f.now);
  const folders = f.folders();
  folders[0].root.size = 7;
  const saving = cache.save('p', folders);
  folders[0].root.size = 99;
  await saving;
  assert.equal((await cache.load('p'))[0].root.size, 7);
  await Promise.all([cache.save('p', folders), cache.invalidate('p')]);
  assert.deepEqual(await cache.load('p'), []);
});

test('malformed and incompatible compressed payloads fail closed and are removed', async () => {
  const f = fixture();
  const cache = new ProjectScanCache(f.state, f.now);
  await cache.save('p', f.folders());
  const [key, records] = [...f.values.entries()][0];
  for (const data of ['bad gzip', gzipSync(JSON.stringify([{ ...f.folders()[0], rows: [[9, '..', 'file', -1, 0, 0, 0, 0, null]] }])).toString('base64')]) {
    f.values.set(key, [{ ...records[0], data }]);
    assert.deepEqual(await cache.load('p'), []);
    assert.deepEqual(f.values.get(key), []);
  }
});

test('oversized projects remove a previous cache instead of persisting outdated totals', async () => {
  const f = fixture();
  const cache = new ProjectScanCache(f.state, f.now);
  await cache.save('p', f.folders());
  const folders = f.folders();
  folders[0].root.children = Array.from({ length: 200001 }, (_, i) => createNode(`f${i}`, '', 1));
  await cache.save('p', folders);
  assert.deepEqual(await cache.load('p'), []);
});

test('complete oversized scans skip serialization before visiting any children', async () => {
  const f = fixture();
  const folders = f.folders();
  const root = folders[0].root;
  root.files = 199999;
  root.folders = 1;
  let visited = false;
  Object.defineProperty(root, 'children', { get() { visited = true; return []; } });
  const cache = new ProjectScanCache(f.state, f.now);
  await cache.save('large', folders);
  assert.equal(visited, false);
  assert.deepEqual(await cache.load('large'), []);
});
