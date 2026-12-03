const assert = require('node:assert/strict');
const { test } = require('node:test');
const Module = require('node:module');

class EventEmitter {
  listeners = new Set();
  event = callback => { this.listeners.add(callback); return { dispose: () => this.listeners.delete(callback) }; };
  fire(value) { for (const callback of [...this.listeners]) callback(value); }
  dispose() { this.listeners.clear(); }
}

let scan;
const settings = new Map();
const load = Module._load;
Module._load = function (request, parent, ...args) {
  if (request === 'vscode') return { EventEmitter, env: { language: 'en' } };
  if (request === './explorer' && parent.filename.endsWith('terminal.js')) return {
    config: () => ({ get: (key, fallback) => settings.get(key) ?? fallback }),
    units: () => 'binary'
  };
  if (request === './measurement' && parent.filename.endsWith('terminal.js')) return { scanFolder: (...args) => scan(...args) };
  return load.call(this, request, parent, ...args);
};
const { TreeSizeTerminal } = require('../dist/terminal');
Module._load = load;

const uri = { fsPath: 'D:/workspace', toString: () => 'file:///D:/workspace' };
const tick = () => new Promise(resolve => setImmediate(resolve));
const makeNode = (name, size, children = []) => ({ name, path: '', size, kind: children.length ? 'directory' : 'file', children,
  files: 1, folders: 0, errors: 0, skipped: 0 });

test('terminal opens, changes depth without rescanning, refreshes, and closes cleanly', async () => {
  let calls = 0;
  let disposed = 0;
  let closed = 0;
  const root = makeNode('root', 42, [makeNode('child', 42, [makeNode('nested', 42)])]);
  scan = async () => { calls++; return root; };
  settings.set('terminal.maxDepth', 1);
  const terminal = new TreeSizeTerminal(uri, () => { disposed++; });
  terminal.onDidClose(() => { closed++; });
  const output = [];
  terminal.onDidWrite(data => output.push(data));
  terminal.open();
  await tick();
  assert.equal(calls, 1);
  assert.equal(terminal.snapshot().scanning, false);
  assert.match(terminal.snapshot().text, /child\/ \[…\]/);
  terminal.handleInput('+');
  assert.match(terminal.snapshot().text, /nested/);
  assert.equal(calls, 1);
  terminal.handleInput('-');
  assert.match(terminal.snapshot().text, /child\/ \[…\]/);
  terminal.handleInput('R');
  await tick();
  assert.equal(calls, 2);
  assert.ok(output.some(data => data.startsWith('\x1b[2J\x1b[H')));
  terminal.handleInput('q');
  terminal.close();
  terminal.dispose();
  assert.equal(disposed, 1);
  assert.equal(closed, 1);
  settings.clear();
});

test('Ctrl+C cancels a running scan and late results cannot replace the cancelled message', async () => {
  let finish;
  let options;
  scan = async (_uri, value) => { options = value; return new Promise(resolve => { finish = resolve; }); };
  const terminal = new TreeSizeTerminal(uri, () => {});
  terminal.open();
  assert.equal(terminal.snapshot().scanning, true);
  terminal.handleInput('\x03');
  assert.equal(options.isCancelled(), true);
  assert.equal(terminal.snapshot().scanning, false);
  finish(makeNode('stale-result', 42));
  await tick();
  assert.match(terminal.snapshot().text, /cancelled/);
  assert.ok(!terminal.snapshot().text.includes('stale-result'));
  scan = async () => makeNode('fresh-result', 84);
  terminal.handleInput('r');
  await tick();
  assert.match(terminal.snapshot().text, /fresh-result/);
  terminal.dispose();
});

test('terminal errors escape control characters and leave the view ready to retry', async () => {
  scan = async () => { throw new Error('broken\x1b[2J'); };
  const terminal = new TreeSizeTerminal(uri, () => {});
  terminal.open();
  await tick();
  assert.equal(terminal.snapshot().scanning, false);
  assert.match(terminal.snapshot().text, /broken\\u001b\[2J/);
  assert.match(terminal.snapshot().text, /Press R to retry/);
  terminal.dispose();
});
