const path = require('node:path');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { runTests } = require('@vscode/test-electron');

async function main() {
  const project = path.resolve(__dirname, '..');
  const local = path.join(project, '.local');
  await fs.mkdir(path.join(local, 'test-runs'), { recursive: true });
  const run = await fs.mkdtemp(path.join(local, 'test-runs', 'extension-'));
  const first = path.join(run, 'first');
  const second = path.join(run, 'second');
  const outside = path.join(run, 'outside');
  await fs.mkdir(path.join(first, 'nested'), { recursive: true });
  await fs.mkdir(path.join(first, '.git'), { recursive: true });
  await fs.mkdir(second, { recursive: true });
  await fs.mkdir(path.join(outside, '.git'), { recursive: true });
  await fs.writeFile(path.join(outside, 'external.txt'), Buffer.alloc(37, 0x61));
  await fs.writeFile(path.join(outside, '.git', 'data'), Buffer.alloc(11));
  await fs.writeFile(path.join(first, 'small.bin'), Buffer.alloc(10, 0x61));
  await fs.writeFile(path.join(first, 'nested', 'large.bin'), Buffer.alloc(2048));
  await fs.writeFile(path.join(first, '.git', 'ignored'), Buffer.alloc(9999));
  await fs.writeFile(path.join(second, 'other.bin'), Buffer.alloc(30));
  const workspace = path.join(run, 'fixture.code-workspace');
  await fs.writeFile(workspace, JSON.stringify({ folders: [{ path: first }, { path: second }], settings: {
    // Existing installations may still have both legacy settings.
    'fileBrowserPlus.autoRefresh': true, 'fileBrowserPlus.refreshDelay': 300,
    'files.watcherExclude': {},
    'security.workspace.trust.enabled': false,
    'workbench.startupEditor': 'none',
    'update.mode': 'none',
    'telemetry.telemetryLevel': 'off',
    'chat.disableAIFeatures': true,
    'extensions.ignoreRecommendations': true,
    'window.restoreWindows': 'none'
  } }, null, 2));
  const candidates = [process.env.VSCODE_EXECUTABLE_PATH,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe'),
    'D:/Microsoft VS Code/Code.exe', 'C:/Program Files/Microsoft VS Code/Code.exe'];
  const executable = candidates.find(candidate => candidate && existsSync(candidate));
  // VS Code terminals may export this flag; the test host must start as Electron.
  delete process.env.ELECTRON_RUN_AS_NODE;
  await runTests({
    ...(executable ? { vscodeExecutablePath: executable } : { cachePath: path.join(local, 'vscode-test') }),
    extensionDevelopmentPath: process.env.FILE_BROWSER_PLUS_EXTENSION_PATH || project,
    extensionTestsPath: path.join(__dirname, 'extension.integration.cjs'),
    extensionTestsEnv: { FILE_BROWSER_PLUS_TEST_RUN: run },
    launchArgs: [workspace, '--hidden-window','--new-window', '--disable-extensions', '--disable-workspace-trust',
      '--skip-welcome', '--skip-release-notes', '--user-data-dir', path.join(run, 'profile'),
      '--extensions-dir', path.join(run, 'extensions')]
  });
}

main().catch(error => { console.error(error); process.exitCode = 1; });
