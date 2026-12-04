const assert = require('node:assert/strict');
const { test } = require('node:test');
const Module = require('node:module');
const path = require('node:path');

class Uri {
  constructor(value) { this.path = value; this.scheme = 'test'; this.fsPath = value; }
  toString() { return 'test:' + this.path; }
  static joinPath(root, child) { return new Uri(path.posix.join(root.path, child)); }
}
const disposable = () => ({ dispose() {} });
class EventEmitter {
  event = () => disposable();
  fire() {}
  dispose() {}
}
let options, directories, files, calls, view, changed, gate, state;
const folder = { uri: new Uri('/project'), name: 'project', index: 0 };
const vscode = {
  Uri, EventEmitter, env: { language: 'en' },
  commands: { executeCommand: async () => {} },
  workspace: {
    workspaceFolders: [folder],
    getConfiguration: () => ({ get: (key, fallback) => options[key] ?? fallback }),
    getWorkspaceFolder: uri => uri.path.startsWith('/project/') ? folder : undefined,
    onDidChangeWorkspaceFolders: disposable,
    onDidChangeConfiguration: disposable,
    onDidSaveTextDocument: disposable,
    createFileSystemWatcher: () => ({ dispose() {}, onDidCreate: disposable, onDidDelete: disposable,
      onDidChange: callback => { changed = callback; return disposable(); } }),
    fs: {
      readDirectory: async uri => { calls.push(['read', uri.path]); return directories[uri.path] ?? []; },
      stat: async uri => {
        calls.push(['stat', uri.path]);
        if (gate) await gate();
        if (!(uri.path in files)) throw new Error('Missing');
        return { type: 1, size: files[uri.path] };
      }
    }
  },
  window: {
    createTreeView: () => {
      view = { visible: false, onDidChangeVisibility: callback => { view.visibility = callback; return disposable(); }, dispose() {} };
      return view;
    },
    withProgress: async (_options, callback) => callback()
  }
};
const load = Module._load;
Module._load = function (request, ...args) { return request === 'vscode' ? vscode : load.call(this, request, ...args); };
const { FileExplorer } = require('../dist/explorer');
Module._load = load;

function setup(t) {
  options = {};
  directories = { '/project': [['src', 2], ['vendor', 2]], '/project/src': [['a', 1]], '/project/vendor': [['b', 1]] };
  files = { '/project/src/a': 10, '/project/vendor/b': 20 };
  calls = [];
  gate = undefined;
  const stored = new Map();
  state = { get: (key, fallback) => structuredClone(stored.get(key) ?? fallback),
    update: async (key, value) => { stored.set(key, structuredClone(value)); } };
  const explorer = new FileExplorer({ appendLine() {} }, state);
  t.after(() => explorer.dispose());
  return explorer;
}
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(check) {
  for (let i = 0; i < 500; i++) { if (check()) return; await tick(); }
  assert.fail('Timed out');
}

test('showing the view reuses fresh statistics; changes only rescan the affected subtree', async t => {
  const explorer = setup(t);
  await explorer.refresh();
  assert.equal(explorer.snapshot()[0].size, 30);
  const initial = calls.length;
  view.visible = true;
  view.visibility({ visible: true });
  await tick();
  assert.equal(calls.length, initial, 'Visibility must not trigger a full scan');
  options.autoRefresh = false;
  files['/project/src/a'] = 40;
  changed(new Uri('/project/src/a'));
  calls = [];
  await explorer.resume();
  assert.equal(explorer.snapshot()[0].size, 60);
  assert.deepEqual(calls, [['read', '/project'], ['read', '/project/src'], ['stat', '/project/src/a']]);
  calls = [];
  await explorer.refresh();
  assert.ok(calls.some(([type, name]) => type === 'stat' && name === '/project/vendor/b'), 'Force refresh bypasses cached subtrees');
});

test('stop drains active I/O, resume continues the checkpoint, and stopped changes are rechecked', async t => {
  const explorer = setup(t);
  directories['/project'] = Array.from({ length: 100 }, (_, i) => [`f${i}`, 1]);
  files = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`/project/f${i}`, 1]));
  const releases = [];
  gate = () => new Promise(resolve => releases.push(resolve));
  const running = explorer.refresh();
  await until(() => releases.length === 16);
  const stopped = explorer.stop();
  assert.match(view.message, /stopped/i);
  gate = undefined;
  releases.forEach(resolve => resolve());
  await Promise.all([running, stopped]);
  assert.equal(calls.length, 17, 'Only the directory and in-flight batch were measured');
  await explorer.resume();
  assert.equal(calls.length, 101, 'Resume does not repeat completed entries');
  assert.equal(explorer.snapshot()[0].size, 100);
  assert.equal(explorer.snapshot()[0].paused, false);
  await explorer.stop();
  files['/project/f0'] = 12;
  changed(new Uri('/project/f0'));
  await explorer.resume();
  assert.equal(explorer.snapshot()[0].size, 111, 'Changes while stopped are included');
});

test('reopening the same project restores persisted totals without filesystem I/O', async t => {
  const explorer = setup(t);
  await explorer.refresh();
  explorer.dispose();
  calls = [];
  const reopened = new FileExplorer({ appendLine() {} }, state);
  t.after(() => reopened.dispose());
  await reopened.resume();
  assert.equal(reopened.snapshot()[0].size, 30);
  assert.equal(reopened.snapshot()[0].cached, true);
  assert.deepEqual(calls, []);
  options.autoRefresh = false;
  changed(new Uri('/project/src/a'));
  await tick();
  reopened.dispose();
  const invalidated = new FileExplorer({ appendLine() {} }, state);
  t.after(() => invalidated.dispose());
  await invalidated.resume();
  assert.equal(invalidated.snapshot()[0].cached, false, 'Dirty statistics were invalidated even with auto-refresh off');
  assert.ok(calls.length > 0);
});

test('stale cached totals stay visible while a full validation replaces them', async t => {
  const explorer = setup(t);
  await explorer.refresh();
  const model = (await explorer.getChildren())[0].model;
  model.validated = Date.now() - 6 * 60_000;
  files['/project/vendor/b'] = 80;
  const releases = [];
  gate = () => new Promise(resolve => releases.push(resolve));
  view.visible = true;
  const refreshing = explorer.refresh(undefined, false);
  await until(() => releases.length > 0);
  assert.equal(explorer.snapshot()[0].size, 30, 'Last complete totals remain visible during validation');
  gate = undefined;
  releases.forEach(resolve => resolve());
  await refreshing;
  assert.equal(explorer.snapshot()[0].size, 90);
});

test('force rescan replaces an in-flight checkpoint and never publishes its obsolete totals', async t => {
  const explorer = setup(t);
  const releases = [];
  gate = () => new Promise(resolve => releases.push(resolve));
  const first = explorer.refresh();
  await until(() => releases.length > 0);
  files['/project/src/a'] = 40;
  const rescan = explorer.refresh();
  await tick();
  gate = undefined;
  releases.forEach(resolve => resolve());
  await Promise.all([first, rescan]);
  assert.equal(explorer.snapshot()[0].size, 60);
  assert.equal(calls.filter(([type, name]) => type === 'read' && name === '/project').length, 2);
});

test('cached statistics never cross project identities or exclusion settings', async t => {
  const explorer = setup(t);
  await explorer.refresh();
  explorer.dispose();
  options.exclude = ['**/vendor'];
  const excluded = new FileExplorer({ appendLine() {} }, state);
  t.after(() => excluded.dispose());
  await excluded.resume();
  assert.equal(excluded.snapshot()[0].size, 10);
  assert.equal(excluded.snapshot()[0].cached, false);
  excluded.dispose();
  vscode.workspace.workspaceFolders = [{ uri: new Uri('/other'), name: 'project', index: 0 }];
  t.after(() => { vscode.workspace.workspaceFolders = [folder]; });
  const other = new FileExplorer({ appendLine() {} }, state);
  t.after(() => other.dispose());
  await other.resume();
  assert.equal(other.snapshot()[0].size, 0);
  assert.equal(other.snapshot()[0].cached, false);
});

test('old checkpoints expire so continuing revalidates metadata completed before stopping', async t => {
  const explorer = setup(t);
  const releases = [];
  gate = () => new Promise(resolve => releases.push(resolve));
  const running = explorer.refresh();
  await until(() => releases.length > 0);
  const stopping = explorer.stop();
  gate = undefined;
  releases.forEach(resolve => resolve());
  await Promise.all([running, stopping]);
  const model = (await explorer.getChildren())[0].model;
  model.sessionStarted = Date.now() - 6 * 60_000;
  files['/project/src/a'] = 70;
  await explorer.resume();
  assert.equal(explorer.snapshot()[0].size, 90, 'Expired checkpoints recheck files even if a watcher missed a change');
});
