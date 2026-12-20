const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

exports.run = async function () {
  const run = process.env.FILE_BROWSER_PLUS_TEST_RUN;
  assert.ok(run, 'Expected isolated test fixture path');
  const extension = vscode.extensions.getExtension('kgraph-ai.file-browser-plus');
  assert.ok(extension, 'Extension is discoverable');
  const api = await extension.activate();
  const commands = await vscode.commands.getCommands(true);
  for (const command of ['calculateFolderSize', 'refresh', 'stopScan', 'resumeScan', 'rescan', 'inspect', 'reveal', 'copySize', 'sort', 'settings', 'openTreeInTerminal', 'chooseResource', 'browse', 'browseFolder', 'preview', 'previewWith', 'newFolder', 'delete', 'permissions']) {
    assert.ok(commands.includes(`fileBrowserPlus.${command}`), `Registered ${command}`);
  }

  const firstUri = vscode.Uri.file(path.join(run, 'first')).toString();
  const secondUri = vscode.Uri.file(path.join(run, 'second')).toString();
  const root = uri => api.getSnapshot().find(entry => entry.uri === uri);
  const deadlineWait = async (description, check) => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (check()) return;
      await wait(100);
    }
    throw new Error(`${description}: ${JSON.stringify(api.getSnapshot())}`);
  };

  await vscode.commands.executeCommand('workbench.view.explorer');
  const tabs = () => vscode.window.tabGroups.all.flatMap(group => group.tabs);
  const originalTabs = tabs().length;
  const calculate = relative => vscode.commands.executeCommand('fileBrowserPlus.calculateFolderSize', vscode.Uri.file(path.join(run, relative)));
  assert.equal(await calculate('first/nested'), 2048, 'Only the selected folder is measured');
  assert.equal(tabs().length, originalTabs, 'Folder calculation does not open a tab');
  assert.deepEqual(api.getSnapshot(), [], 'Opening Explorer and measuring one folder leave workspace totals empty');
  await vscode.commands.executeCommand('fileBrowserPlus.rescan');
  assert.equal(api.getSnapshot().length, 2, 'Multiple workspace roots');
  assert.equal(root(firstUri).size, 2058, 'Recursive size excludes .git');
  assert.equal(root(firstUri).files, 2);
  assert.equal(root(firstUri).folders, 1);
  assert.equal(root(secondUri).size, 30);
  console.log('PASS activation, commands, multiple roots, initial totals, default exclusion');

  await vscode.commands.executeCommand('fileBrowserPlus.stopScan');
  assert.ok(api.getSnapshot().every(entry => entry.paused && !entry.scanning));
  const stoppedChange = path.join(run, 'first', 'while-stopped.bin');
  await fs.writeFile(stoppedChange, Buffer.alloc(17));
  await wait(800);
  assert.equal(root(firstUri).size, 2058, 'File events do not restart a stopped scan');
  await vscode.commands.executeCommand('fileBrowserPlus.resumeScan');
  assert.equal(root(firstUri).size, 2075, 'Continue scanning incorporates stopped changes');
  assert.ok(api.getSnapshot().every(entry => !entry.paused && !entry.scanning));
  await fs.unlink(stoppedChange);
  await vscode.commands.executeCommand('fileBrowserPlus.rescan');
  assert.equal(root(firstUri).size, 2058, 'Explicit rescan recalculates current filesystem contents');
  console.log('PASS stop, file events while stopped, continue scanning, and force rescan');

  const added = path.join(run, 'first', 'new.bin');
  await fs.writeFile(added, Buffer.alloc(123));
  await wait(900);
  assert.equal(root(firstUri).size, 2058);
  await vscode.commands.executeCommand('fileBrowserPlus.refresh');
  assert.equal(root(firstUri).size, 2181);
  await fs.writeFile(added, Buffer.alloc(456));
  await wait(900);
  assert.equal(root(firstUri).size, 2181);
  await vscode.commands.executeCommand('fileBrowserPlus.rescan');
  assert.equal(root(firstUri).size, 2514);
  await fs.unlink(added);
  await vscode.commands.executeCommand('fileBrowserPlus.files.focus');
  await wait(900);
  assert.equal(root(firstUri).size, 2514);
  console.log('PASS file changes and view focus leave statistics unchanged until manual calculation');

  const settings = vscode.workspace.getConfiguration('fileBrowserPlus');
  await settings.update('exclude', ['**/.git', '**/nested'], vscode.ConfigurationTarget.Workspace);
  await deadlineWait('Configuration clears obsolete totals', () => !root(firstUri));
  await fs.writeFile(added, Buffer.alloc(80));
  await wait(900);
  assert.deepEqual(api.getSnapshot(), [], 'Exclusion changes do not trigger a scan');
  await vscode.commands.executeCommand('fileBrowserPlus.rescan');
  assert.equal(root(firstUri).size, 90);
  assert.equal(root(secondUri).size, 30, 'Other root remains correct');
  console.log('PASS exclusion setting changes');

  const inspect = async relativePath => {
    const uri = vscode.Uri.file(path.join(run, relativePath));
    await vscode.commands.executeCommand('fileBrowserPlus.inspect', uri);
    const result = api.getPropertySnapshots().find(value => value.uri === uri.toString());
    assert.ok(result, `Property panel exists: ${relativePath}`);
    assert.equal(result.scanning, false);
    assert.equal(result.error, undefined);
    assert.ok(result.ctime > 0, 'Creation time is included');
    assert.ok(result.mtime > 0, 'Modification time is included');
    return result;
  };
  assert.equal((await inspect('first')).size, undefined, 'Folder properties load without a scan');
  assert.equal(await calculate('first/.git'), 9999, 'Explicitly selected .git is fully measured');
  assert.equal(await calculate('first/nested'), 2048, 'Explicitly selected excluded folder is fully measured');
  assert.equal(await calculate('first'), 12137, 'Folder command includes all descendants despite workspace exclusions');
  assert.equal((await inspect('outside/external.txt')).size, 37, 'Properties supports files outside the workspace');
  assert.equal((await inspect('outside')).size, undefined);
  assert.equal(await calculate('outside'), 48, 'Folder command supports outside folders, including .git contents');
  const panelCount = api.getPropertySnapshots().length;
  await inspect('outside');
  assert.equal(api.getPropertySnapshots().length, panelCount, 'Reopening a path reuses its property panel');
  assert.equal(root(firstUri).size, 90, 'Sidebar keeps applying its exclusion rules');
  console.log('PASS properties, dates, panel reuse, excluded paths, outside files, and outside folders');

  await settings.update('exclude', ['**/.git'], vscode.ConfigurationTarget.Workspace);
  const before = new Set(vscode.window.terminals);
  assert.equal(settings.get('terminal.maxDepth'), 2, 'Default terminal Level is 2');
  await vscode.commands.executeCommand('fileBrowserPlus.openTreeInTerminal', vscode.Uri.file(path.join(run, 'first')), 2);
  await deadlineWait('Terminal completes the directory size tree', () => api.getTerminalSnapshots().some(snapshot =>
    !snapshot.scanning && snapshot.text.includes('large.bin')));
  const tree = api.getTerminalSnapshots()[0];
  assert.match(tree.text, /small\.bin/);
  assert.match(tree.text, /nested\//);
  assert.ok(tree.text.includes('ignored'), 'Explicit terminal tree includes excluded .git contents');
  assert.match(tree.text, /Depth 2/);
  const terminal = vscode.window.terminals.find(value => !before.has(value));
  assert.ok(terminal, 'Integrated terminal is created');
  terminal.dispose();
  await deadlineWait('Closed terminals release their sessions', () => api.getTerminalSnapshots().length === 0);
  await vscode.commands.executeCommand('fileBrowserPlus.openTreeInTerminal', vscode.Uri.file(path.join(run, 'first', 'small.bin')), 1);
  await deadlineWait('File selection opens its parent folder tree', () => api.getTerminalSnapshots().some(snapshot =>
    !snapshot.scanning && snapshot.uri === firstUri && snapshot.text.includes('nested/')));
  assert.match(api.getTerminalSnapshots()[0].text, /Depth 1/);
  assert.ok(!api.getTerminalSnapshots()[0].text.includes('large.bin'), 'Level 1 hides deeper files');
  for (const value of vscode.window.terminals) if (!before.has(value)) value.dispose();
  console.log('PASS terminal command, explicit Levels, complete totals, file selection, and session cleanup');

  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(run, 'first', 'small.bin')));
  await vscode.window.showTextDocument(document);
  assert.ok(vscode.window.activeTextEditor, 'File can be opened');
  assert.deepEqual(api.getSnapshot(), [], 'Terminal measurements and opening a file do not calculate workspace sizes');
  const jsonBytes = Buffer.alloc(10_000_001, 32);
  jsonBytes.write('{}');
  for (const [filename, size] of [['at-limit.json', 10_000_000], ['over-limit.json', 10_000_001]]) {
    const target = vscode.Uri.file(path.join(run, 'outside', filename));
    await fs.writeFile(target.fsPath, jsonBytes.subarray(0, size));
    await vscode.commands.executeCommand('fileBrowserPlus.preview', target);
    if (size === 10_000_000) {
      await deadlineWait('10 MB opens in the JSON tree', () => {
        const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
        return tab?.label === filename && tab.input instanceof vscode.TabInputWebview;
      });
    } else {
      await deadlineWait('Larger JSON opens as text', () => vscode.window.activeTextEditor?.document.uri.toString() === target.toString());
    }
  }
  console.log('PASS exact JSON size boundary and text-editor fallback');
  const previewFixture = async (uri) => {
    await vscode.commands.executeCommand('fileBrowserPlus.preview', uri);
    await deadlineWait('File opens in its preview tab', () => {
      const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
      return tab?.label === path.basename(uri.fsPath) && tab.input instanceof vscode.TabInputWebview;
    });
  };
  // Fixtures live in the checkout, not in the installed VSIX.
  const demo = (...parts) => vscode.Uri.file(path.resolve(__dirname, '..', 'demo', ...parts));
  await previewFixture(demo('templates', 'station.ejs'));
  for (const name of ['survey.sqlite','stations.csv','stations.parquet']) {
    await previewFixture(demo('data', name));
  }
  for (const name of ['scan.tiff','survey.eml','route.vsdx','guide.epub','survey.ofd']) {
    await previewFixture(demo('documents', name));
  }
  const bundle = vscode.Uri.file(path.join(run,'outside','directory.pages'));
  const { unzipSync } = require('fflate');
  const packageFiles = unzipSync(await fs.readFile(demo('iwork', 'survey.pages').fsPath));
  for (const [name, bytes] of Object.entries(packageFiles)) {
    if (name.endsWith('/')) continue;
    const member = vscode.Uri.joinPath(bundle,...name.split('/'));
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(member,'..'));
    await vscode.workspace.fs.writeFile(member,bytes);
  }
  await previewFixture(bundle);
  console.log('PASS document and template preview commands, including an iWork directory package');
  const archiveNames = ['harbor.tar.gz', 'harbor.zip', 'harbor.7z', 'harbor.rar'];
  const openArchive = name => vscode.commands.executeCommand('fileBrowserPlus.preview', demo('archives', name));
  const allTabs = () => vscode.window.tabGroups.all.flatMap(group => group.tabs);
  const archiveTabs = () => allTabs().filter(tab => tab.input instanceof vscode.TabInputWebview && archiveNames.includes(tab.label));
  await openArchive('harbor.tar.gz');
  assert.equal(vscode.workspace.fs.isWritableFileSystem('file-browser-plus-archive'), false);
  await deadlineWait('Archive command opens the preview tab', () => archiveTabs().length === 1);
  await vscode.commands.executeCommand('workbench.action.newGroupRight');
  await Promise.all(['harbor.zip', 'harbor.7z', 'harbor.rar'].map(openArchive));
  await deadlineWait('Only the latest archive is open across all groups', () =>
    archiveTabs().length === 1 && vscode.window.tabGroups.activeTabGroup.activeTab?.label === 'harbor.rar');
  assert.ok(allTabs().some(tab => tab.label === 'at-limit.json'), 'The independent JSON preview stays open');
  await vscode.window.tabGroups.close(archiveTabs()[0]);
  await deadlineWait('Closing releases the archive tab', () => archiveTabs().length === 0);
  await openArchive('harbor.rar');
  await deadlineWait('The closed archive can be reopened', () => archiveTabs().length === 1);
  console.log('PASS single archive preview across editor groups, concurrent opens and reopening');

  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  const model = demo('models', 'marker.gltf');
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(model));
  await vscode.commands.executeCommand('fileBrowserPlus.preview');
  await deadlineWait('Preview targets the active glTF text editor without an explicit URI', () => {
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    return tab?.label === 'marker.gltf' && tab.input instanceof vscode.TabInputWebview;
  });
  console.log('PASS preview from the active glTF text editor');
  const activeInput = () => vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  const expectEditor = async (uri, type) => {
    await deadlineWait(`Expected ${type} for ${uri.path}`, () => {
      const input = activeInput();
      return input instanceof vscode.TabInputCustom && input.uri.toString() === uri.toString() && input.viewType === type;
    });
  };
  const html = demo('field-guide.html');
  for (const uri of [html, demo('data', 'stations.csv'), vscode.Uri.file(path.join(run, 'outside', 'external.txt'))]) {
    await vscode.commands.executeCommand('vscode.open', uri);
    await deadlineWait('Normal text opening is preserved', () => vscode.window.activeTextEditor?.document.uri.toString() === uri.toString());
  }
  await vscode.commands.executeCommand('vscode.openWith', html, 'fileBrowserPlus.previewEditor');
  await expectEditor(html, 'fileBrowserPlus.previewEditor');
  await vscode.commands.executeCommand('vscode.openWith', html, 'default');
  await deadlineWait('Reopen as editable HTML', () => vscode.window.activeTextEditor?.document.uri.toString() === html.toString());
  const mixed = vscode.Uri.file(path.join(run, 'first', 'stations.ParQUet'));
  await vscode.workspace.fs.copy(demo('data', 'stations.parquet'), mixed);
  for (const uri of [demo('data', 'stations.parquet'), mixed, demo('office', 'soundings.xlsx'), demo('archives', 'harbor.tar.gz'), demo('pdf', 'survey.pdf')]) {
    await vscode.commands.executeCommand('vscode.open', uri);
    await expectEditor(uri, 'fileBrowserPlus.binaryPreview');
    await vscode.commands.executeCommand('fileBrowserPlus.preview', uri);
    await expectEditor(uri, 'fileBrowserPlus.binaryPreview');
  }
  console.log('PASS native text defaults, HTML Open With, direct binary previews and command reuse');
  await fs.writeFile(path.join(run, 'result.json'), JSON.stringify({ passed: true, snapshot: api.getSnapshot() }, null, 2));
  console.log('All extension integration checks passed.');
};
