const assert = require('node:assert/strict');
const { test } = require('node:test');
const Module = require('node:module');

class EventEmitter {
  listeners = new Set();
  event = callback => { this.listeners.add(callback); return { dispose: () => this.listeners.delete(callback) }; };
  async fire(value) { await Promise.all([...this.listeners].map(callback => callback(value))); }
}
const panels = [];
let clipboard;
let measure;
const uri = { path: '/outside/A&B', fsPath: 'D:/outside/A&B', scheme: 'file', toString: () => 'file:///D:/outside/A%26B' };
const stat = { type: 2, size: 0, ctime: 1700000000000, mtime: 1700000001000, permissions: 1 };
const vscode = {
  env: { language: 'en', clipboard: { writeText: async text => { clipboard = text; } } },
  FileType: { File: 1, Directory: 2, SymbolicLink: 64 }, FilePermission: { Readonly: 1 }, ViewColumn: { Beside: -2 },
  workspace: { fs: { stat: async () => stat } },
  window: { createWebviewPanel: () => {
    const close = new EventEmitter();
    const receive = new EventEmitter();
    const panel = { onDidDispose: close.event, reveal: () => {}, dispose: () => { void close.fire(); },
      receive, webview: { html: '', onDidReceiveMessage: receive.event, postMessage: async () => true } };
    panels.push(panel);
    return panel;
  } }
};
const load = Module._load;
Module._load = function (request, parent, ...args) {
  if (request === 'vscode') return vscode;
  if (request === './explorer' && parent.filename.endsWith('properties.js')) return {
    config: () => ({ get: (_key, fallback) => fallback }), units: () => 'binary'
  };
  if (request === './measurement' && parent.filename.endsWith('properties.js')) return { measureResource: (...args) => measure(...args) };
  return load.call(this, request, parent, ...args);
};
const { ResourceProperties } = require('../dist/properties');
Module._load = load;

test('Properties renders filesystem metadata and supports copying and the tree action', async () => {
  let opened;
  let disposed = 0;
  let scans = 0;
  measure = async () => {
    scans++;
    return { kind: 'directory', size: 2048, files: 2, folders: 1, errors: 0, skipped: 0 };
  };
  const properties = new ResourceProperties(uri, async value => { opened = value; }, () => { disposed++; });
  await properties.refresh();
  const panel = panels.at(-1);
  assert.match(panel.webview.html, /A&amp;B/);
  assert.match(panel.webview.html, /data-action="calculate"/);
  assert.match(panel.webview.html, /Not calculated/);
  await panel.receive.fire({ action: 'refresh' });
  assert.equal(scans, 0);
  assert.equal(properties.snapshot().size, undefined);
  await panel.receive.fire({ action: 'calculate' });
  assert.equal(scans, 1);
  assert.match(panel.webview.html, /2 KiB/);
  assert.match(panel.webview.html, /Created/);
  assert.match(panel.webview.html, /Modified/);
  assert.match(panel.webview.html, /Read-only/);
  assert.match(panel.webview.html, /default-src 'none'/);
  assert.equal(properties.snapshot().ctime, stat.ctime);
  await panel.receive.fire({ action: 'copyPath' });
  assert.equal(clipboard, uri.fsPath);
  await panel.receive.fire({ action: 'copySize' });
  assert.equal(clipboard, '2048');
  await panel.receive.fire({ action: 'tree' });
  assert.equal(opened, uri);
  properties.dispose();
  properties.dispose();
  assert.equal(disposed, 1);
});

test('Properties cancellation prevents late scan results from replacing cancelled state', async () => {
  let finish;
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  let options;
  measure = async (_uri, value) => { options = value; started(); return new Promise(resolve => { finish = resolve; }); };
  const properties = new ResourceProperties(uri, async () => {}, () => {});
  await properties.refresh();
  const refresh = panels.at(-1).receive.fire({ action: 'calculate' });
  await ready;
  await panels.at(-1).receive.fire({ action: 'cancel' });
  assert.equal(options.isCancelled(), true);
  finish({ kind: 'directory', size: 42, files: 1, folders: 0, errors: 0, skipped: 0 });
  await refresh;
  assert.equal(properties.snapshot().size, undefined);
  assert.equal(properties.snapshot().cancelled, true);
  properties.dispose();
});

test('Properties displays escaped errors without reporting successful zero size', async () => {
  measure = async () => { throw new Error('<img src=x onerror=alert(1)>'); };
  const properties = new ResourceProperties(uri, async () => {}, () => {});
  await properties.refresh(true);
  const html = panels.at(-1).webview.html;
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.equal(properties.snapshot().size, undefined);
  assert.equal(properties.snapshot().scanning, false);
  properties.dispose();
});
