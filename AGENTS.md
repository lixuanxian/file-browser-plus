# File Browser Plus contributor guide

File Browser Plus is a TypeScript extension for desktop VS Code. Open this directory as the workspace. The extension ID is `kgraph-ai.file-browser-plus`. Commands, views and settings use `fileBrowserPlus`.

- Write code, comments, logs and documentation in English. Use Chinese for conversation and progress updates. Keep the English and Simplified Chinese UI strings in sync.
- Use `npm ci` followed by `npm test`. Run `npm run test:extension` for command or filesystem changes and `npm run package` for changes affecting shipped files. F5 launches the development host.
- Register contributions in `package.json` and handlers in `src/extension.ts`. Use `workspace.fs` for provider-aware browsing, reading and management. Keep native permission operations scoped to supported host paths.
- Treat preview files as input data. Keep document content separate from trusted webview code, preserve the resource restrictions, and show readable errors for unsupported or oversized documents.
- Keep representative, redistributable samples in `demo/`. Keep maintained regression tests in `test/` and build tools in `scripts/`. Place disposable tests, logs, screenshots, profiles and VSIX packages under the ignored `.local/` tree.
- Prefer Bash with LF endings for shell scripts. On this Windows environment use MSYS2 at `D:/msys2/usr/bin/bash.exe` with `/usr/bin` on PATH. Use English branch names and commit messages.
