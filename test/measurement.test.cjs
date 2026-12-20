const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const Module = require('node:module');

class Uri {
  constructor(value) { this.path = value; this.fsPath = value; }
  static joinPath(root, child) { return new Uri(path.posix.join(root.path, child)); }
}
let files;
let directories;
let statCalls;
const vscode = { Uri, workspace: {
  getWorkspaceFolder: () => { throw new Error('Manual measurements must not require a workspace'); },
  getConfiguration: () => { throw new Error('Manual measurements must not consult exclusion settings'); },
  fs: {
    stat: async uri => {
      statCalls++;
      const value = files[uri.path];
      if (!value) throw new Error('File unavailable');
      return value;
    },
    readDirectory: async uri => directories[uri.path] ?? []
  }
} };
const load = Module._load;
Module._load = function (request, ...args) { return request === 'vscode' ? vscode : load.call(this, request, ...args); };
const { measureResource } = require('../dist/measurement');
Module._load = load;
const { ScanCancelled } = require('../dist/scanner');

test('manual folder measurements include .git, hidden files, and excluded directory descendants', async () => {
  files = { '/project': { type: 2 }, '/project/.git/objects': { type: 1, size: 7 },
    '/project/node_modules/lib.js': { type: 1, size: 19 }, '/project/.env': { type: 1, size: 3 } };
  directories = { '/project': [['.git', 2], ['node_modules', 2], ['.env', 1]],
    '/project/.git': [['objects', 1]], '/project/node_modules': [['lib.js', 1]] };
  statCalls = 0;
  const result = await measureResource(new Uri('/project'));
  assert.equal(result.size, 29);
  assert.equal(result.files, 3);
  assert.equal(result.folders, 2);
});

test('manual file measurements work without any workspace and include zero-byte files', async () => {
  files = { '/outside/a.bin': { type: 1, size: 123 }, '/outside/empty': { type: 1, size: 0 } };
  statCalls = 0;
  const result = await measureResource(new Uri('/outside/a.bin'));
  assert.equal(result.size, 123);
  assert.equal(result.kind, 'file');
  assert.equal((await measureResource(new Uri('/outside/empty'))).size, 0);
});

test('explicitly selected link targets are measured while child links remain skipped', async () => {
  files = { '/link-file': { type: 65, size: 42 }, '/link-folder': { type: 66 }, '/link-folder/file': { type: 1, size: 8 } };
  directories = { '/link-folder': [['file', 1], ['loop', 66]] };
  statCalls = 0;
  assert.equal((await measureResource(new Uri('/link-file'))).size, 42);
  const result = await measureResource(new Uri('/link-folder'));
  assert.equal(result.size, 8);
  assert.equal(result.skipped, 1);
});

test('cancelled manual measurements stop before filesystem operations', async () => {
  statCalls = 0;
  await assert.rejects(measureResource(new Uri('/outside'), { isCancelled: () => true }), ScanCancelled);
  assert.equal(statCalls, 0);
});

test('unsupported and inaccessible entries report failures instead of zero sizes', async () => {
  files = { '/unknown': { type: 0 } };
  await assert.rejects(measureResource(new Uri('/unknown')), /does not expose/);
  await assert.rejects(measureResource(new Uri('/missing')), /unavailable/);
});

test('local scans enumerate natively, count empty files and skip directory links', async t => {
  const fs = require('node:fs/promises');
  const base = path.resolve(__dirname, '../.local/test-runs');
  await fs.mkdir(base, { recursive: true });
  const directory = await fs.mkdtemp(path.join(base, 'local-metadata-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(path.join(directory, 'bytes.bin'), Buffer.alloc(123));
  await fs.mkdir(path.join(directory, 'nested'));
  await fs.writeFile(path.join(directory, 'nested', 'empty'), Buffer.alloc(0));
  await fs.symlink(path.join(directory, 'nested'), path.join(directory, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  const root = new Uri(directory.replace(/\\/g, '/'));
  root.scheme = 'file';
  files = { [root.path]: { type: 2 } };
  directories = {}; // The provider has no listing for this native folder.
  statCalls = 0;
  const result = await measureResource(root);
  assert.equal(result.size, 123);
  assert.equal(result.files, 2);
  assert.equal(result.folders, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.errors, 0);
  assert.equal(statCalls, 1, 'Only the explicitly selected root needs a VS Code stat request');
});
