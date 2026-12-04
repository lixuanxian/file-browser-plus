const assert = require('node:assert/strict');
const { test } = require('node:test');
const Module = require('node:module');
const { posix } = require('node:path');
const { gzipSync } = require('node:zlib');

const vscode = { workspace: {}, window: {}, Uri: {}, env: { language: 'en' }, ViewColumn: { Active: 1 }, FileType: { Directory: 2 } };
const load = Module._load;
Module._load = function (request, ...args) {
  return request === 'vscode' ? vscode : load.call(this, request, ...args);
};
const { Previews } = require('../dist/preview');
Module._load = load;

const uri = path => ({ path, toString: () => 'virtual:' + path });
const first = uri('/one/readings.gz');
const second = uri('/two/readings.gz');
const third = uri('/three/final.gz');
const disposable = () => ({ dispose() {} });

function fixture(t) {
  const panels = [];
  const reads = [];
  const stat = { type: 1, mtime: 1, size: 100 };
  const fs = {
    stat: async () => stat,
    readFile: async target => { reads.push(target.path); return gzipSync(target.path); }
  };
  let changed;
  vscode.workspace = {
    fs, getConfiguration: () => ({ get: (_, fallback) => fallback }),
    onDidSaveTextDocument: disposable,
    createFileSystemWatcher: () => ({
      ...disposable(), onDidChange(fn) { changed = fn; return disposable(); },
      onDidDelete: disposable, onDidCreate: disposable
    })
  };
  vscode.Uri = { joinPath: (base, ...parts) => uri(posix.join(base.path, ...parts)) };
  vscode.window = { createWebviewPanel: (_, title) => {
    let onClose;
    const panel = {
      title, reveal() {}, webview: { html: '', cspSource: 'test', onDidReceiveMessage: disposable, asWebviewUri: value => value },
      onDidDispose(fn) { onClose = fn; return { dispose() { onClose = undefined; } }; },
      dispose() { onClose?.(); }
    };
    panels.push(panel);
    return panel;
  } };
  const previews = new Previews(uri('/extension'));
  t.after(() => previews.dispose());
  return { previews, panels, reads, fs, stat, changed: target => changed(target) };
}

test('rapid archive selections share one tab and wait for uncancellable provider reads', async t => {
  const { previews, panels, reads, fs } = fixture(t);
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const readFile = fs.readFile;
  fs.readFile = async target => {
    const result = await readFile(target);
    if (target === first) { started.resolve(); await resume.promise; }
    return result;
  };
  const opening = previews.open(first);
  await started.promise;
  const skipped = previews.open(second);
  const latest = previews.open(third);
  const repeated = previews.open(third);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reads, [first.path]);
  assert.equal(panels.length, 1);
  assert.equal(panels[0].title, 'final.gz');
  assert.match(panels[0].webview.html, /aria-busy="true"/);
  resume.resolve();
  await Promise.all([opening, skipped, latest, repeated]);
  assert.deepEqual(reads, [first.path, third.path]);
  assert.match(panels[0].webview.html, /<bdi>final<\/bdi>/);
});

test('one cached listing survives closing the tab, expires after 60 seconds and tracks changes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const { previews, panels, reads, stat, changed } = fixture(t);
  await previews.open(first);
  panels[0].dispose();
  t.mock.timers.tick(59_999);
  await previews.open(first);
  assert.deepEqual(reads, [first.path]);
  t.mock.timers.tick(1);
  await previews.open(first);
  assert.equal(reads.length, 2);
  await previews.open(second);
  await previews.open(first);
  assert.deepEqual(reads.slice(2), [second.path, first.path]);
  stat.mtime++;
  await previews.open(first);
  assert.equal(reads.length, 5);
  panels.at(-1).dispose();
  changed(first);
  await previews.open(first);
  assert.equal(reads.length, 6);
});

test('a delayed command lookup cannot replace a later archive opened from the folder browser', async t => {
  const { previews, panels, fs, stat, reads } = fixture(t);
  const lookup = Promise.withResolvers();
  fs.stat = target => target === first ? lookup.promise : Promise.resolve(stat);
  const older = previews.open(first, undefined, () => assert.fail('unexpected directory'));
  await previews.open(third);
  lookup.resolve(stat);
  await older;
  assert.equal(panels.length, 1);
  assert.equal(panels[0].title, 'final.gz');
  assert.deepEqual(reads, [third.path]);
});
