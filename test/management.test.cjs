const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const Module = require('node:module');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');

const uri = file => ({ scheme: 'file', fsPath: file, path: pathToFileURL(file).pathname, toString: () => pathToFileURL(file).href });
const local = path.resolve(__dirname, '../.local/test-runs');
async function fixture() {
  await fs.mkdir(local, { recursive: true });
  return uri(await fs.mkdtemp(path.join(local,'management-')));
}
const vscode = {
  env: { language:'en' },
  FileType:{File:1,Directory:2,SymbolicLink:64}, FilePermission:{Readonly:1},
  Uri:{joinPath:(parent,name)=>uri(path.join(parent.fsPath,name))},
  workspace: {
    getWorkspaceFolder: () => undefined,
    fs: {
      isWritableFileSystem: () => true,
      stat: async target => {
        const s = await fs.lstat(target.fsPath);
        return { type:s.isDirectory() ? 2 : s.isSymbolicLink() ? 65 : 1, size:s.size };
      }
    }
  },
  window: {}
};
const originalLoad = Module._load;
Module._load = function(request,...args) {
  return request === 'vscode' ? vscode : originalLoad.call(this,request,...args);
};
const {newFolder,deleteResource,folderNameError,protectedRoot} = require('../dist/management');
const {editPermissions,permissions,modeText} = require('../dist/permissions');
Module._load = originalLoad;

test('folder names and filesystem roots follow native platform rules', () => {
  for (const name of ['..','.', 'a/b','a\\b','']) assert.ok(folderNameError(name,false));
  for (const name of ['aux.txt','COM1','NUL','ending.','a:b']) assert.ok(folderNameError(name,true));
  assert.equal(folderNameError('Survey 2026',true),undefined);
  assert.equal(folderNameError('aux.txt',false),undefined);
  assert.equal(protectedRoot(uri(path.parse(local).root)),true);
});

test('new folder creates exactly one child and handles duplicate and cancelled requests', async () => {
  const parent = await fixture();
  vscode.window.showInputBox = async () => 'Survey 2026';
  assert.ok(await newFolder(parent));
  assert.ok((await fs.stat(path.join(parent.fsPath,'Survey 2026'))).isDirectory());
  await assert.rejects(newFolder(parent), {code:'EEXIST'});
  vscode.window.showInputBox = async () => undefined;
  assert.equal(await newFolder(parent),false);
});

test('deletion cancellation, exact target details, trash and recursive intent', async () => {
  const target = await fixture();
  let args;
  vscode.window.showWarningMessage = async (_text, options) => {
    assert.equal(options.modal,true);
    assert.ok(options.detail.startsWith(target.fsPath+'\n'));
    return undefined;
  };
  vscode.workspace.fs.delete = async (...values) => { args = values; };
  assert.equal(await deleteResource(target),false);
  assert.equal(args,undefined);
  vscode.window.showWarningMessage = async (_text,_options,accept) => accept;
  assert.equal(await deleteResource(target),true);
  assert.deepEqual(args,[target,{recursive:true,useTrash:true}]);
});

test('an item replaced during the deletion prompt is preserved', async () => {
  const parent = await fixture();
  const target = uri(path.join(parent.fsPath,'current.txt'));
  await fs.writeFile(target.fsPath,'Original');
  vscode.window.showWarningMessage = async (_text,_options,accept) => {
    await fs.rename(target.fsPath,path.join(parent.fsPath,'original.txt'));
    await fs.writeFile(target.fsPath,'Replacement');
    return accept;
  };
  vscode.workspace.fs.delete = async () => assert.fail('The replacement must stay intact');
  await assert.rejects(deleteResource(target),/replaced/);
  assert.equal(await fs.readFile(target.fsPath,'utf8'),'Replacement');
});

test('workspace roots and read-only providers reject changes before displaying a dialog', async () => {
  const target = await fixture();
  vscode.window.showWarningMessage = async () => assert.fail('Unexpected dialog');
  vscode.workspace.getWorkspaceFolder = () => ({uri:target});
  try { await assert.rejects(deleteResource(target),/root/); }
  finally { vscode.workspace.getWorkspaceFolder = () => undefined; }
  vscode.workspace.fs.isWritableFileSystem = () => false;
  try {
    await assert.rejects(newFolder(target),/read-only/);
    await assert.rejects(deleteResource(target),/read-only/);
  } finally { vscode.workspace.fs.isWritableFileSystem = () => true; }
});

test('POSIX numeric and symbolic permission display includes special bits', () => {
  assert.equal(modeText(0o2750),'2750 (rwxr-s---)');
  assert.equal(modeText(0o1700),'1700 (rwx-----T)');
  assert.equal(modeText(0o4755),'4755 (rwsr-xr-x)');
});

test('native permissions can be read and edited without changing file contents', async () => {
  const parent = await fixture();
  const target = uri(path.join(parent.fsPath,'Survey [海港] & tide.txt'));
  await fs.writeFile(target.fsPath,'Survey');
  const stat = await vscode.workspace.fs.stat(target);
  const details = await permissions(target,stat,true);
  assert.equal(details.editable,true);
  assert.ok(details.owner);
  if (process.platform === 'win32') {
    assert.ok(details.rules?.length);
    vscode.window.showQuickPick = async choices => choices.find(c => c.sheet === false);
    assert.ok(await editPermissions(target));
    assert.equal((await fs.lstat(target.fsPath)).mode & 0o200,0);
    assert.ok(await editPermissions(target));
    assert.ok((await fs.lstat(target.fsPath)).mode & 0o200);
  } else {
    vscode.window.showInputBox = async options => {
      assert.equal(options.validateInput('0750'),undefined);
      assert.ok(options.validateInput('0988'));
      return '0750';
    };
    assert.ok(await editPermissions(target));
    assert.equal((await fs.lstat(target.fsPath)).mode & 0o7777,0o750);
  }
  assert.equal(await fs.readFile(target.fsPath,'utf8'),'Survey');
});

test('a directory link can be removed without acting recursively on its target', async () => {
  const parent = await fixture();
  const target = path.join(parent.fsPath,'observations');
  await fs.mkdir(target);
  const link = uri(path.join(parent.fsPath,'shortcut'));
  await fs.symlink(target,link.fsPath,process.platform === 'win32' ? 'junction' : 'dir');
  const originalStat = vscode.workspace.fs.stat;
  vscode.workspace.fs.stat = async () => ({type:66});
  vscode.window.showWarningMessage = async (_text,_options,accept) => accept;
  vscode.workspace.fs.delete = async (selected,options) => {
    assert.equal(selected.fsPath,link.fsPath);
    assert.deepEqual(options,{recursive:false,useTrash:true});
  };
  try {
    assert.equal((await permissions(link,{type:66})).editable,false);
    assert.ok(await deleteResource(link));
    assert.ok((await fs.stat(target)).isDirectory());
  } finally { vscode.workspace.fs.stat = originalStat; }
});

test('virtual provider permissions reflect reported metadata', async () => {
  const details = await permissions({scheme:'memfs'},{permissions:1});
  assert.equal(details.text,'Read-only');
  assert.equal(details.editable,false);
});
