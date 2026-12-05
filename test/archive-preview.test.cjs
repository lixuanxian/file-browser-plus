const assert = require('node:assert/strict');
const { test } = require('node:test');
const Module = require('node:module');
const { posix } = require('node:path');
const { gzipSync } = require('node:zlib');
const { zipSync } = require('fflate');

const vscode = { workspace: {}, window: {}, Uri: {}, env: { language: 'en' }, ViewColumn: { Active: 1 }, FileType: { File:1, Directory: 2 },
  EventEmitter: class { event = () => disposable(); dispose() {} }, CancellationError: class extends Error {} };
const load = Module._load;
Module._load = function (request, ...args) {
  return request === 'vscode' ? vscode : load.call(this, request, ...args);
};
const { Previews } = require('../dist/preview');
const { readPreviewFile } = require('../dist/preview-read');
const { readArchive } = require('../dist/archive-listing');
const { previewLimit } = require('../dist/preview-limit');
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
  let changed, provider;
  vscode.workspace = {
    fs, getConfiguration: () => ({ get: (_, fallback) => fallback }),
    registerFileSystemProvider(_, value) { provider = value; return disposable(); },
    onDidOpenTextDocument: disposable, onDidCloseTextDocument: disposable,
    onDidSaveTextDocument: disposable,
    createFileSystemWatcher: () => ({
      ...disposable(), onDidChange(fn) { changed = fn; return disposable(); },
      onDidDelete: disposable, onDidCreate: disposable
    })
  };
  vscode.Uri = {
    from: parts => ({ ...parts, toString: () => parts.scheme + '://' + parts.authority + parts.path }),
    joinPath: (base, ...parts) => uri(posix.join(base.path, ...parts))
  };
  vscode.FileSystemError = Object.fromEntries(['FileNotFound', 'FileNotADirectory', 'Unavailable', 'NoPermissions']
    .map(code => [code, () => new Error(code)]));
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
  return { previews, panels, reads, fs, stat, provider, changed: target => changed(target) };
}

function directory(files, size) {
  return { mtime: 1, size, bytesRead: size, format: 'zip', truncated: false, entries: Object.entries(files).map(([path, bytes]) =>
    ({ path, size: bytes.length, type: 'file', encrypted: false })) };
}

test('nested previews retain their parent archives after the listing closes and release them on close', async t => {
  const { fs, stat, provider } = fixture(t);
  const files = { 'data/result.txt': Buffer.from('first'), 'data/./result.txt': Buffer.from('second'), 'empty': Buffer.alloc(0) };
  const inner = zipSync(files);
  const outerFiles = { 'inside.zip': inner };
  const outer = zipSync(outerFiles);
  fs.readFile = async () => outer;
  stat.size = outer.length;
  const archive = uri('/outside.zip');
  const parent = provider.attach(archive, directory(outerFiles, outer.length));
  const inside = parent.member(0);
  const child = provider.attach(inside, directory(files, inner.length));
  parent.dispose();
  assert.equal(provider.parent(inside), archive);
  const first = child.member(0), second = child.member(1);
  assert.equal(provider.parent(first), inside);
  assert.equal(first.path, second.path);
  assert.notEqual(first.authority, second.authority);
  const folder = vscode.Uri.from({ ...first, path: '/data' });
  assert.deepEqual(provider.readDirectory(folder), [['result.txt', vscode.FileType.File]]);
  assert.equal((await provider.stat(folder)).type, vscode.FileType.Directory);
  assert.throws(() => provider.writeFile(first, Buffer.from('edit')), /NoPermissions/);
  assert.equal((await provider.readFile(child.member(2))).length, 0);
  const lease = provider.retain(first);
  child.dispose();
  const bytes = await provider.readFile(first);
  assert.equal(Buffer.from(bytes).toString(), 'first');
  bytes.fill(0);
  assert.equal(Buffer.from(await provider.readFile(first)).toString(), 'first');
  assert.equal(Buffer.from(await provider.readFile(second)).toString(), 'second');
  stat.mtime++;
  await assert.rejects(provider.readFile(second), /Unavailable/);
  lease.dispose();
  await assert.rejects(provider.readFile(first), /FileNotFound/);
  await assert.rejects(provider.readFile(inside), /FileNotFound/);
});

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

test('available memory lowers the 200 MB default, and oversized reads require approval for each operation', async t => {
  assert.equal(previewLimit(4_000_000_000), 200_000_000);
  assert.equal(previewLimit(400_000_000), 50_000_000);
  assert.equal(previewLimit(NaN), 200_000_000);
  const { fs, stat, reads } = fixture(t);
  const signal = new AbortController().signal;
  const prompts = [];
  let approve = false;
  vscode.window.showWarningMessage = async (message, options, proceed) => {
    prompts.push([message, options.detail]);
    return approve ? proceed : undefined;
  };
  await assert.rejects(readPreviewFile(first, signal, 99), vscode.CancellationError);
  assert.equal(reads.length, 0);
  assert.match(prompts[0][1], /100 B/);
  approve = true;
  await readPreviewFile(first, signal, 99);
  assert.equal(reads.length, 1);
  stat.size = 0;
  fs.readFile = async () => Buffer.alloc(100);
  approve = false;
  await assert.rejects(readPreviewFile(second, signal, 99), vscode.CancellationError);
  assert.equal(prompts.length, 3);
  stat.size = 100;
  await readPreviewFile(second, signal, 100);
  assert.equal(prompts.length, 3);
});

test('Preview With opens a renamed archive and honors subsequent format choices and cancellation', async t => {
  const { previews, panels, fs } = fixture(t);
  const target = uri('/backup.json');
  fs.readFile = async () => zipSync({ 'readme.txt': Buffer.from('hello') });
  let format = 'archive';
  vscode.window.showQuickPick = async items => items.find(item => item.format === format);
  await previews.openWith(target);
  assert.match(panels[0].webview.html, /readme\.txt/);
  format = 'rar';
  await previews.openWith(target);
  assert.match(panels[0].webview.html, /Cannot read the archive/);
  format = undefined;
  await previews.openWith(target);
  assert.equal(panels.length, 1);
  format = 'tsv';
  fs.readFile = async () => Buffer.from('x\ty\n1\t2');
  await previews.openWith(target);
  assert.match(panels[1].webview.html, /class="format">TSV/);
  format = 'markdown';
  await previews.openWith(target);
  assert.match(panels[2].webview.html, /class="format">MARKDOWN/);
});

test('expanded data can be approved independently for listings and member reads', async t => {
  fixture(t);
  const target = uri('/renamed');
  const signal = new AbortController().signal;
  const input = { bytes: gzipSync('some words in a stream') };
  let prompts = 0, approve = false;
  vscode.window.showWarningMessage = async (_, options, proceed) => {
    prompts++;
    assert.match(options.detail, /Expanded data/);
    return approve ? proceed : undefined;
  };
  await assert.rejects(readArchive(input, target, 'gz', signal, 4), vscode.CancellationError);
  approve = true;
  const listing = await readArchive(input, target, 'gz', signal, 4);
  const path = listing.entries[0].path;
  assert.equal(path, 'renamed.out');
  const result = await readArchive(input, target, 'gz', signal, 4, { index: 0, path });
  assert.equal(Buffer.from(result).toString(), 'some words in a stream');
  assert.equal(prompts, 3);
});
