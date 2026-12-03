import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import { parse, resolve } from 'node:path';
import { t } from './text';

export function folderNameError(name: string, windows: boolean): string | undefined {
  if (!name.trim() || name === '.' || name === '..' || /[/\\\x00-\x1f]/.test(name)) {
    return t('Enter one folder name.', '请输入一个文件夹名称。');
  }
  if (windows && (/[<>:"|?*]|[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name))) {
    return t('Windows does not support this folder name.', 'Windows 不支持此名称。');
  }
  return undefined;
}

export function protectedRoot(uri: vscode.Uri): boolean {
  if (uri.path === '/' || !uri.path || (uri.scheme === 'file' && parse(resolve(uri.fsPath)).root === resolve(uri.fsPath))) return true;
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  return !!folder && (folder.uri.toString() === uri.toString() ||
    (uri.scheme === 'file' && process.platform === 'win32' && resolve(folder.uri.fsPath).toLowerCase() === resolve(uri.fsPath).toLowerCase()));
}

function writable(uri: vscode.Uri): void {
  if (vscode.workspace.fs.isWritableFileSystem(uri.scheme) === false) throw new Error(t('This filesystem is read-only.', '此文件系统为只读。'));
}

export async function newFolder(parent: vscode.Uri): Promise<boolean> {
  writable(parent);
  const stat = await vscode.workspace.fs.stat(parent);
  if (!(stat.type & vscode.FileType.Directory)) throw new Error(t('Select a parent folder.', '请选择父文件夹。'));
  const validate = (name: string) => folderNameError(name, parent.scheme === 'file' && process.platform === 'win32');
  const name = await vscode.window.showInputBox({ title: t('New folder', '新建文件夹'), prompt: parent.fsPath, validateInput: validate });
  if (name === undefined) return false;
  const error = validate(name);
  if (error) throw new Error(error);
  const target = vscode.Uri.joinPath(parent, name);
  if (parent.scheme === 'file') await fs.mkdir(target.fsPath, { recursive: false });
  else {
    try {
      await vscode.workspace.fs.stat(target);
      throw new Error(t('An item already has that name.', '此名称已被使用。'));
    } catch (error) {
      if (!(error instanceof vscode.FileSystemError) || error.code !== 'FileNotFound') throw error;
    }
    await vscode.workspace.fs.createDirectory(target);
  }
  return true;
}

export async function deleteResource(uri: vscode.Uri): Promise<boolean> {
  writable(uri);
  if (protectedRoot(uri)) throw new Error(t('The filesystem or workspace root cannot be deleted here.', '此处无法删除文件系统根目录或工作区根目录。'));
  const stat = await vscode.workspace.fs.stat(uri);
  const original = uri.scheme === 'file' ? await fs.lstat(uri.fsPath, { bigint: true }) : undefined;
  const directory = Boolean(stat.type & vscode.FileType.Directory) && !(stat.type & vscode.FileType.SymbolicLink);
  const label = t('Delete', '删除');
  const detail = t('VS Code uses the trash where available. Other providers may delete permanently.', '支持回收站时，VS Code 会使用回收站。其他文件系统可能会永久删除。');
  const result = await vscode.window.showWarningMessage(directory ? t('Delete this folder and its contents?', '删除此文件夹及全部内容？') :
    t('Delete this item?', '删除此条目？'), { modal: true, detail: uri.fsPath + '\n\n' + detail }, label);
  if (result !== label) return false;
  if (protectedRoot(uri)) throw new Error(t('This item is now a workspace root.', '此条目现为工作区根目录。'));
  if (original) {
    const current = await fs.lstat(uri.fsPath, { bigint: true });
    if (current.dev !== original.dev || current.ino !== original.ino || current.birthtimeNs !== original.birthtimeNs) {
      throw new Error(t('This item was replaced. Select it again to delete it.', '此条目已被替换，请重新选择后再删除。'));
    }
  } else if ((await vscode.workspace.fs.stat(uri)).type !== stat.type) {
    throw new Error(t('This item changed type. Select it again to delete it.', '此条目类型已更改，请重新选择后再删除。'));
  }
  await vscode.workspace.fs.delete(uri, { recursive: directory, useTrash: true });
  return true;
}
