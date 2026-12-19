import * as vscode from 'vscode';
import { config, entryUri, isEntry, FileExplorer, units } from './explorer';
import { scanFolder } from './measurement';
import { ScanCancelled } from './scanner';
import { formatSize, parseTreeLevel, type UnitSystem } from './format';
import { FolderBrowser } from './browser';
import { Previews } from './preview';
import { deleteResource, newFolder } from './management';
import { editPermissions } from './permissions';
import { ResourceProperties } from './properties';
import { t } from './text';
import { TreeSizeTerminal } from './terminal';

function targetUri(value: unknown): vscode.Uri | undefined {
  if (isEntry(value)) return entryUri(value);
  if (value instanceof vscode.Uri) return value;
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  return input instanceof vscode.TabInputCustom ? input.uri : vscode.window.activeTextEditor?.document.uri;
}

export function activate(context: vscode.ExtensionContext) {
  const output = vscode.window.createOutputChannel(t('File Browser Plus', '增强文件浏览器'));
  const explorer = new FileExplorer(output, context.globalState);
  const previews = new Previews(context.extensionUri);
  for (const { viewType } of context.extension.packageJSON.contributes.customEditors) {
    context.subscriptions.push(vscode.window.registerCustomEditorProvider(viewType, previews, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: true
    }));
  }
  const browsers = new Map<string, FolderBrowser>();
  const treeTerminals = new Set<TreeSizeTerminal>();
  const propertyPanels = new Map<string, ResourceProperties>();
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  status.name = t('File Size', '文件大小');
  status.command = 'fileBrowserPlus.inspect';
  let statusGeneration = 0;
  let disposed = false;

  async function updateStatus(): Promise<void> {
    const generation = ++statusGeneration;
    const editor = vscode.window.activeTextEditor;
    if (disposed || !editor || editor.document.isUntitled || !config().get('showStatusBar', true)) { status.hide(); return; }
    try {
      const stat = await vscode.workspace.fs.stat(editor.document.uri);
      if (disposed || generation !== statusGeneration) return;
      const size = formatSize(stat.size, config().get<UnitSystem>('unitSystem', 'binary'));
      status.text = `$(file-binary) ${size}`;
      status.tooltip = t(`${stat.size.toLocaleString()} bytes on disk · Click for details`, `${stat.size.toLocaleString()} 字节（已保存）· 点击查看详情`);
      status.show();
    } catch { if (generation === statusGeneration) status.hide(); }
  }

  async function inspect(value?: unknown): Promise<void> {
    const uri = targetUri(value);
    if (!uri) { await chooseResource(); return; }
    try {
      const key = uri.toString();
      let properties = propertyPanels.get(key);
      if (properties) properties.show();
      else {
        properties = new ResourceProperties(uri, openTreeInTerminal, () => propertyPanels.delete(key), manage);
        propertyPanels.set(key, properties);
      }
      await properties.refresh();
    } catch (error) {
      output.appendLine(String(error));
      void vscode.window.showErrorMessage(t(`Unable to calculate size: ${String(error)}`, `无法统计大小：${String(error)}`));
    }
  }

  async function chooseResource(): Promise<void> {
    const choice = await vscode.window.showQuickPick([
      { label: t('Choose a file', '选择文件'), folder: false },
      { label: t('Choose a folder', '选择文件夹'), folder: true }
    ], { placeHolder: t('Inspect any file or folder, including outside the workspace', '查看任意文件或文件夹的属性，包括工作区以外的路径') });
    if (!choice) return;
    const selected = await vscode.window.showOpenDialog({
      canSelectFiles: !choice.folder, canSelectFolders: choice.folder, canSelectMany: false,
      openLabel: t('Show Properties', '查看属性')
    });
    if (selected?.[0]) await inspect(selected[0]);
  }

  async function openTreeInTerminal(value?: unknown, requestedLevel?: unknown): Promise<void> {
    let uri = targetUri(value);
    if (!uri) {
      const folders = vscode.workspace.workspaceFolders ?? [];
      if (folders.length === 1) uri = folders[0]!.uri;
      else if (folders.length > 1) {
        const choice = await vscode.window.showQuickPick(folders.map(folder => ({ label: folder.name, description: folder.uri.fsPath, uri: folder.uri })),
          { placeHolder: t('Choose a folder for the size tree', '选择要查看大小树的文件夹') });
        if (!choice) return;
        uri = choice.uri;
      }
    }
    if (!uri) {
      void vscode.window.showInformationMessage(t('Open a workspace folder or select a file or folder first.', '请先打开工作区或选择文件、文件夹。'));
      return;
    }
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (!(stat.type & vscode.FileType.Directory)) uri = vscode.Uri.joinPath(uri, '..');
      let level: number;
      if (typeof requestedLevel === 'number' && Number.isInteger(requestedLevel) && requestedLevel >= 1 && requestedLevel <= 20) {
        level = requestedLevel;
      } else {
        const input = await vscode.window.showInputBox({
          title: t('Directory Size Tree — Level', '目录大小树 — Level'),
          prompt: t('Enter a depth from 1 to 20. Use + / - in the terminal to adjust it later.', '输入层级（1–20），打开后仍可在终端按 + / - 调整。'),
          value: String(config().get<number>('terminal.maxDepth', 2)),
          validateInput: value => parseTreeLevel(value) !== undefined
            ? undefined : t('Enter a whole number between 1 and 20.', '请输入 1 到 20 之间的整数。')
        });
        if (input === undefined) return;
        level = parseTreeLevel(input)!;
      }
      const session = new TreeSizeTerminal(uri, () => treeTerminals.delete(session), level);
      treeTerminals.add(session);
      try {
        const terminal = vscode.window.createTerminal({
          name: t(`Tree Sizes: ${uri.path.split('/').pop() || uri.fsPath}`, `目录大小树：${uri.path.split('/').pop() || uri.fsPath}`),
          pty: session, iconPath: new vscode.ThemeIcon('terminal')
        });
        terminal.show();
      } catch (error) { session.dispose(); throw error; }
    } catch (error) {
      output.appendLine(String(error));
      void vscode.window.showErrorMessage(t(`Unable to open size tree: ${String(error)}`, `无法打开目录大小树：${String(error)}`));
    }
  }

  async function chooseFolder(openLabel = t('Browse Folder', '浏览文件夹')): Promise<vscode.Uri | undefined> {
    const selected = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false,
      openLabel });
    return selected?.[0];
  }

  async function calculateFolderSize(value?: unknown): Promise<number | undefined> {
    const uri = value instanceof vscode.Uri ? value : await chooseFolder(t('Calculate Folder Size', '计算文件夹大小'));
    if (!uri) return;
    if (!((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory)) {
      throw new Error(t('Select a folder to calculate its size.', '请选择要计算大小的文件夹。'));
    }
    const name = uri.path.split('/').pop() || uri.fsPath;
    return vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification, cancellable: true,
      title: t(`Calculating folder size: ${name}`, `正在计算文件夹大小：${name}`)
    }, async (progress, token) => {
      let reported = 0;
      const isCancelled = () => disposed || token.isCancellationRequested;
      try {
        const result = await scanFolder(uri, {
          concurrency: config().get<number>('concurrency', 16), isCancelled,
          onProgress: entries => {
            if (isCancelled() || Date.now() - reported < 200) return;
            reported = Date.now();
            progress.report({ message: t(`${entries.toLocaleString()} entries`, `${entries.toLocaleString()} 项`) });
          }
        });
        if (isCancelled()) return;
        if (result.error) throw new Error(result.error);
        const { size, files, folders, errors, skipped } = result;
        const summary = `${name}: ${formatSize(size, units())} · `
          + t(`${files} files · ${folders} subfolders`, `${files} 个文件 · ${folders} 个子文件夹`)
          + (skipped ? t(` · ${skipped} skipped`, ` · 已跳过 ${skipped} 项`) : '');
        const copy = t('Copy bytes', '复制字节数');
        const choice = errors
          ? vscode.window.showWarningMessage(summary + t(` · Partial total (${errors} inaccessible)`, ` · 统计不完整（${errors} 项无法访问）`), copy)
          : vscode.window.showInformationMessage(summary, copy);
        void choice.then(async action => {
          if (action === copy) await vscode.env.clipboard.writeText(String(size));
        }).then(undefined, error => output.appendLine(String(error)));
        return size;
      } catch (error) {
        if (error instanceof ScanCancelled) return;
        throw error;
      }
    });
  }

  async function calculateWorkspaceSizes(): Promise<void> {
    await vscode.commands.executeCommand('fileBrowserPlus.files.focus');
    await explorer.refresh();
  }

  async function browse(value?: unknown): Promise<void> {
    let uri = targetUri(value);
    if (!uri) {
      const folders = vscode.workspace.workspaceFolders ?? [];
      if (folders.length === 1) uri = folders[0]!.uri;
      else if (folders.length > 1) {
        const choice = await vscode.window.showQuickPick([
          ...folders.map(folder => ({ label: folder.name, description: folder.uri.fsPath, uri: folder.uri })),
          { label: t('Choose another folder…', '选择其他文件夹…'), uri: undefined }
        ], { title: t('Browse folder', '浏览文件夹') });
        if (!choice) return;
        uri = choice.uri ?? await chooseFolder();
      } else uri = await chooseFolder();
    }
    if (!uri) return;
    if (!((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory)) uri = vscode.Uri.joinPath(uri, '..');
    const root = vscode.workspace.getWorkspaceFolder(uri)?.uri ?? uri;
    const key = root.toString();
    let browser = browsers.get(key);
    if (browser) { browser.show(); await browser.navigate(uri); }
    else {
      browser = new FolderBrowser(root, uri, context.extensionUri, async (action, target, offset) => {
        if (action === 'preview') return previews.open(target, offset);
        if (action === 'previewWith') return previews.openWith(target);
        if (action === 'inspect') return inspect(target);
        return manage(action, target);
      }, () => browsers.delete(key));
      browsers.set(key, browser);
      await browser.refresh();
    }
  }

  async function manage(action: 'newFolder' | 'delete' | 'permissions', uri: vscode.Uri): Promise<void> {
    const changed = action === 'newFolder' ? await newFolder(uri) : action === 'delete' ? await deleteResource(uri) : await editPermissions(uri);
    if (!changed) return;
    const properties = propertyPanels.get(uri.toString());
    if (action === 'delete') properties?.dispose();
    else if (properties) await properties.refresh();
    await Promise.all([...browsers.values()].map(browser => browser.refresh()));
    explorer.markChanged(uri);
  }

  async function onTarget(value: unknown, action: 'newFolder' | 'permissions' | 'delete' | 'preview' | 'previewWith'): Promise<void> {
    let uri = targetUri(value);
    if (!uri) {
      if (action === 'newFolder') uri = await chooseFolder();
      else {
        const selection = await vscode.window.showOpenDialog({ canSelectMany: false, canSelectFiles: true, canSelectFolders: action !== 'preview' && action !== 'previewWith' });
        uri = selection?.[0];
      }
    }
    if (!uri) return;
    if (action === 'previewWith') {
      if (!((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory)) await previews.openWith(uri);
    } else if (action === 'preview') {
      await previews.open(uri, undefined, browse);
    } else {
      if (action === 'newFolder' && !((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory)) uri = vscode.Uri.joinPath(uri, '..');
      await manage(action, uri);
    }
  }

  const register = (name: string, callback: (...args: unknown[]) => unknown) =>
    vscode.commands.registerCommand(`fileBrowserPlus.${name}`, async (...args: unknown[]) => {
      try { return await callback(...args); }
      catch (error) {
        output.appendLine(String(error));
        void vscode.window.showErrorMessage(String(error));
        return undefined;
      }
    });
  context.subscriptions.push(output, explorer, status, previews,
    { dispose: () => { for (const browser of browsers.values()) browser.dispose(); } },
    register('browse', browse),
    register('browseFolder', async () => { const uri = await chooseFolder(); if (uri) await browse(uri); }),
    register('preview', value => onTarget(value, 'preview')),
    register('previewWith', value => onTarget(value, 'previewWith')),
    register('newFolder', value => onTarget(value, 'newFolder')),
    register('delete', value => onTarget(value, 'delete')),
    register('permissions', value => onTarget(value, 'permissions')),
    { dispose: () => { disposed = true; statusGeneration++; } },
    { dispose: () => { for (const session of treeTerminals) session.dispose(); } },
    { dispose: () => { for (const properties of propertyPanels.values()) properties.dispose(); } },
    register('calculateFolderSize', calculateFolderSize),
    register('refresh', calculateWorkspaceSizes), // Preserve existing keybindings.
    register('stopScan', () => explorer.stop()),
    register('resumeScan', () => explorer.resume()),
    register('rescan', calculateWorkspaceSizes),
    register('inspect', inspect),
    register('chooseResource', chooseResource),
    register('openTreeInTerminal', (value, level) => openTreeInTerminal(value, level)),
    register('reveal', async value => { const uri = targetUri(value); if (uri) await vscode.commands.executeCommand('revealInExplorer', uri); }),
    register('copySize', async value => {
      if (!isEntry(value) || !value.node) return;
      if (value.node.kind === 'link' || value.node.kind === 'unknown' || value.node.error) {
        void vscode.window.showInformationMessage(t('No measured size is available for this entry.', '该条目没有可用的大小统计。'));
        return;
      }
      await vscode.env.clipboard.writeText(String(value.node.size));
    }),
    register('settings', () => vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${context.extension.id}`)),
    register('sort', async () => {
      const choice = await vscode.window.showQuickPick([
        { label: t('Size: largest first', '大小：从大到小'), value: 'size' },
        { label: t('Name: A → Z', '名称：A → Z'), value: 'name' }
      ], { placeHolder: t('Sort files and folders', '选择文件与文件夹的排序方式') });
      if (choice) await config().update('sortBy', choice.value, vscode.ConfigurationTarget.Global);
    }),
    vscode.window.onDidChangeActiveTextEditor(() => { void updateStatus(); }),
    vscode.workspace.onDidSaveTextDocument(document => { explorer.markChanged(document.uri); void updateStatus(); }),
    vscode.workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration('fileBrowserPlus')) void updateStatus(); })
  );
  const watcher = vscode.workspace.createFileSystemWatcher('**/*');
  const onFileChange = (uri: vscode.Uri) => {
    explorer.markChanged(uri);
    if (uri.toString() === vscode.window.activeTextEditor?.document.uri.toString()) void updateStatus();
  };
  context.subscriptions.push(watcher, watcher.onDidChange(onFileChange), watcher.onDidCreate(onFileChange), watcher.onDidDelete(onFileChange));
  void updateStatus();

  return {
    refresh: () => explorer.refresh(), getSnapshot: () => explorer.snapshot(),
    getTerminalSnapshots: () => [...treeTerminals].map(session => session.snapshot()),
    getPropertySnapshots: () => [...propertyPanels.values()].map(properties => properties.snapshot())
  };
}
