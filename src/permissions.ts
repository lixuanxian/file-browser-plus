import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { t } from './text';

const execute = promisify(execFile);

export function modeText(mode: number): string {
  const letters = [...'rwxrwxrwx'].map((letter, i) => mode & (1 << (8 - i)) ? letter : '-');
  for (const [index, bit, on, off] of [[2, 0o4000, 's', 'S'], [5, 0o2000, 's', 'S'], [8, 0o1000, 't', 'T']] as const) {
    if (mode & bit) letters[index] = letters[index] === 'x' ? on : off;
  }
  return (mode & 0o7777).toString(8).padStart(4, '0') + ' (' + letters.join('') + ')';
}

export type PermissionInfo = { text: string; editable: boolean; mode?: number; owner?: string; rules?: string[] };
const powershell = () => join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
async function runWindowsScript(script: string, uri: vscode.Uri, timeout?: number): Promise<string> {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const { stdout } = await execute(powershell(), ['-NoProfile','-NonInteractive','-STA','-EncodedCommand',encoded], {
    windowsHide: true, env: { ...process.env, FILE_BROWSER_PLUS_SELECTED_PATH: uri.fsPath }, encoding: 'utf8',
    ...(timeout ? { timeout } : {})
  });
  return stdout;
}

const describeAcl = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$acl = Get-Acl -LiteralPath $env:FILE_BROWSER_PLUS_SELECTED_PATH
$rules = @($acl.Access | ForEach-Object { '{0} | {1} | {2}' -f $_.IdentityReference, $_.AccessControlType, $_.FileSystemRights })
[pscustomobject]@{owner = [string]$acl.Owner; rules = $rules} | ConvertTo-Json -Compress
`;


export async function permissions(uri: vscode.Uri, stat: vscode.FileStat, includeAcl = false): Promise<PermissionInfo> {
  const fallback = stat.permissions === undefined ? t('Not reported by provider', '文件系统未提供')
    : stat.permissions & vscode.FilePermission.Readonly ? t('Read-only', '只读') : t('Writable', '可写');
  if (uri.scheme !== 'file') return { text: fallback, editable: false };
  try {
    const native = await fs.lstat(uri.fsPath);
    if (native.isSymbolicLink()) return { text: t('Symbolic link', '符号链接'), editable: false };
    if (process.platform === 'win32') {
      const description = native.isDirectory() ? t('Windows access control list', 'Windows 访问控制列表')
        : native.mode & 0o200 ? t('Writable attribute · Windows ACL', '可写属性 · Windows ACL')
          : t('Read-only attribute · Windows ACL', '只读属性 · Windows ACL');
      const info: PermissionInfo = { text: description, editable: true, mode: native.mode };
      if (includeAcl) {
        try {
          const acl = JSON.parse(await runWindowsScript(describeAcl, uri, 5000));
          if (typeof acl.owner === 'string') info.owner = acl.owner;
          if (Array.isArray(acl.rules)) info.rules = acl.rules.filter((rule: unknown) => typeof rule === 'string');
        } catch { /* Filesystems without readable ACLs can still expose the read-only attribute. */ }
      }
      return info;
    }
    return { text: modeText(native.mode), editable: true, mode: native.mode, owner: 'UID ' + native.uid + ' · GID ' + native.gid };
  } catch { return { text: fallback, editable: false }; }
}

// SHObjectProperties opens Explorer's native property sheet. The file path is passed as data.
const securitySheet = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class FileBrowserPlusShell {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool SHObjectProperties(IntPtr owner, uint type, string path, string page);
}
"@
if (-not [FileBrowserPlusShell]::SHObjectProperties([IntPtr]::Zero, 2, $env:FILE_BROWSER_PLUS_SELECTED_PATH, $null)) {
  throw 'Windows could not open the file property sheet.'
}`;

export async function editPermissions(uri: vscode.Uri): Promise<boolean> {
  const stat = await vscode.workspace.fs.stat(uri);
  const info = await permissions(uri, stat);
  if (!info.editable || info.mode === undefined || uri.scheme !== 'file') {
    throw new Error(t('Permission editing is unavailable for this resource.', '此资源不支持权限编辑。'));
  }
  const original = await fs.lstat(uri.fsPath);
  if (original.isSymbolicLink()) throw new Error(t('Select the link target to edit permissions.', '请选择链接目标后再编辑权限。'));
  let mode: number;
  if (process.platform === 'win32') {
    const sheet = t('Open Windows Properties → Security', '打开 Windows 属性 → 安全');
    const readonly = Boolean(!(original.mode & 0o200));
    const choice = await vscode.window.showQuickPick([
      { label: sheet, sheet: true },
      ...(!original.isDirectory() ? [{ label: readonly ? t('Clear read-only attribute', '清除只读属性') :
        t('Set read-only attribute', '设置只读属性'), sheet: false }] : [])
    ], { title: uri.fsPath, placeHolder: t('Edit access permissions or file attributes', '编辑访问权限或文件属性') });
    if (!choice) return false;
    if (choice.sheet) {
      await runWindowsScript(securitySheet, uri);
      return true;
    }
    mode = readonly ? original.mode | 0o200 : original.mode & ~0o222;
  } else {
    const input = await vscode.window.showInputBox({ title: uri.fsPath,
      prompt: t('Owner, group and other permissions in octal (e.g. 644 or 0755)', '输入八进制权限（如 644 或 0755）'),
      value: (original.mode & 0o7777).toString(8).padStart(4, '0'),
      validateInput: value => /^[0-7]{3,4}$/.test(value) ? undefined : t('Enter 3 or 4 octal digits.', '请输入 3 或 4 位八进制数字。') });
    if (input === undefined) return false;
    if (!/^[0-7]{3,4}$/.test(input)) throw new Error(t('Invalid permission mode.', '权限模式无效。'));
    mode = Number.parseInt(input, 8);
  }
  const current = await fs.lstat(uri.fsPath);
  if (current.isSymbolicLink() || original.dev !== current.dev || original.ino !== current.ino || original.mode !== current.mode) {
    throw new Error(t('This item changed. Reopen its permissions.', '此条目已更改，请重新打开权限。'));
  }
  await fs.chmod(uri.fsPath, mode & 0o7777);
  return true;
}
