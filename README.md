# File Browser Plus

File Browser Plus is a desktop VS Code extension for browsing folders, previewing files and managing filesystem properties. It includes English and Simplified Chinese interfaces and works offline. Open **File Browser Plus** in the Activity Bar, expand a folder and select a file. To open the details list in an editor tab, choose **Browse in File Browser Plus** from a folder's context menu.

## File browser

- Use the sidebar for a workspace tree with recursive sizes. Name sorting puts folders first. The toolbar also offers largest-first sorting and a manual refresh.
- Use the editor list for one directory at a time. Navigate with the path buttons, Back, Forward and Up. Filter by filename or sort by name, file size or modification time. Click an entry's name to open it. Click another cell in its row to select it for Properties or Delete. When a name has focus, use ↑/↓ to select, Enter to open or Delete to request removal. Alt+←/→ moves through history and Alt+↑ opens the parent.
- **File Browser Plus: Browse Any Folder…** opens a directory outside the workspace. Multiple workspace roots have separate trees. Unsupported preview types open in their regular VS Code editor.
- **Show Properties** displays the full path, logical bytes, dates and recursive folder counts. On Windows it also shows the read-only attribute, owner and readable access rules. **Edit Permissions…** can change a file's read-only attribute or open Windows Properties, where the **Security** tab edits ACLs. Locally hosted POSIX paths show the numeric and symbolic modes and support three- or four-digit octal edits.
- **New Folder…** creates a child of the current directory. **Delete…** identifies the target and prompts before removal. VS Code requests the trash where the provider supports it. Workspace and filesystem roots are protected.
- Filesystem providers can expose different metadata and operations. Browsing, ordinary previews and directory measurements use VS Code URIs. Native permission editing requires a local `file:` URI.

## Preview formats

| Type | Formats | What appears |
| --- | --- | --- |
| Audio and voice messages | WAV, MP3, FLAC, Ogg/OGA, Opus, WebA, M4A, AAC, AMR, AWB, SILK/SLK/AUD, CAF, 3GA | Playback controls. Ogg Opus, mobile voice recordings and Tencent SILK have local decoding support. |
| Video | MP4/M4V, MOV, WebM, MKV, 3GP/3G2, AVI, OGV | Video player with seek, volume and fullscreen controls where supported by VS Code. |
| Images | PNG, JPEG, GIF, WebP, SVG, BMP, AVIF, ICO | Image preview, including animation in supported formats. |
| PDF and Illustrator | PDF, PDF-compatible AI | Bundled PDF.js viewer with previous and next page controls. Illustrator files need PDF compatibility enabled at save time. |
| HTML | HTML, HTM | Static page with local images, audio and video in webview-native codecs, inline CSS and local stylesheets. Resource references can point to the document directory and its descendants. |
| Markdown | MD, Markdown, MDown | Linked contents, task lists, tables, syntax-highlighted code blocks, local images and clickable links to files or folders under the document directory. |
| Design | PSD, PSB, Sketch, FIG, XD | Photoshop's saved composite image or a design package's embedded PNG preview. Sketch, Figma and XD previews depend on the export including that image. |
| 3D | GLB, glTF 2.0, OBJ, STL, PLY, FBX | Interactive model with orbit, pan, zoom and fit. glTF supports local buffers, ordinary local textures and bundled Draco and Meshopt mesh decoders. OBJ displays geometry. Use the arrow keys, +/− and Home with the canvas focused. |
| Tabular data | CSV, TSV, Parquet | Column headers and up to 100 rows × 40 columns. CSV/TSV use the first record as headers, preserving quoted multiline fields. Parquet shows column types and the stored row count. |
| SQLite | SQLITE, SQLITE3, DB | Expand tables to inspect declared column types and sample rows from an in-memory, read-only copy of the main file. Separate WAL contents, views and virtual tables are outside this preview. |
| Microsoft Office | DOCX, XLSX, XLSB, PPTX and their XML template, macro-enabled and slideshow variants | Word headings, formatted text, tables and embedded pictures. Worksheets show saved cells with supported date, percent and numeric formats. Slides place text and pictures using slide, layout and master coordinates. |
| WPS Office | WPS/WPT, ET/ETT, DPS/DPT and OOXML exports | Writer text, spreadsheets and slide content. The reader detects the native compound-document structure and OOXML packages. |
| Apache OpenOffice | ODT/OTT, ODS/OTS, ODP/OTP, ODG/OTG | Writer text and tables, Calc sheets, Impress slides and Draw pages with basic shapes and text from OpenDocument packages. |

The Word, Excel and PowerPoint samples were opened with Microsoft Office build 16.0.19127.20936. The OpenDocument samples were saved and reopened with Apache OpenOffice 4.1.17. The three native WPS samples were saved and reopened with WPS Office for Linux 12.1.2.29183.

The office compatibility target is current Microsoft 365 / modern Office, WPS Office and Apache OpenOffice. The extension reads document structures. A filesystem timestamp does not identify the authoring application version. Legacy Office 97–2003 and pre-2020 application compatibility are outside the supported matrix. Previews display saved content. Macros and spreadsheet formulas never execute.

The native media player handles supported codecs directly. **Play with bundled codecs** also handles recordings that play silently because VS Code supports only the video stream. The extension tries local conversion automatically on a decode error. Converted previews accept inputs up to 64 MiB and play up to five minutes of audio or 90 seconds of video. Conversion runs in a disposable worker and leaves the original file intact.

HTML and Markdown accept up to 2 MiB of input. Office and design archives accept up to 32 MiB with additional limits on expanded parts. Photoshop, models, SQLite and Parquet accept up to 64 MiB. Photoshop composites are limited to 16 megapixels. Large tables show a bounded sample. Password-protected files, DRM media, models requiring additional texture transcoders, and proprietary design documents without a saved preview may need their authoring application.

## Try the samples

Open this project's `demo/` folder in VS Code. In the File Browser Plus tree, try `field-guide.html`, `audio/voice-note.opus`, `pdf/survey.pdf`, `models/marker.glb` and `data/survey.sqlite`. The sample guide in `demo/README.md` describes the expected content. The VSIX includes the same demo directory.

## Size tools

The status bar shows the active file's saved size. **Show Properties** measures any accessible file or folder, including paths outside a workspace. Child links are skipped during recursive scans. An explicitly inspected link is measured through its target. Inaccessible entries produce partial totals.

**Open Tree Size in Terminal** opens an integrated terminal tree. Choose a depth from 1 to 20, then press **+** or **−** to change depth, **R** to recalculate, **Ctrl+C** to cancel or **Q** to close. Explicit properties and terminal measurements include accessible items excluded from the automatic sidebar scan.

| Setting | Default |
| --- | --- |
| `fileBrowserPlus.sortBy` | `name` (or `size`) |
| `fileBrowserPlus.unitSystem` | `binary` (or `decimal`) |
| `fileBrowserPlus.exclude` | `["**/.git"]` |
| `fileBrowserPlus.autoRefresh` / `fileBrowserPlus.refreshDelay` | `true` / 1500 ms |
| `fileBrowserPlus.showStatusBar` / `fileBrowserPlus.concurrency` | `true` / 16 operations |
| `fileBrowserPlus.terminal.maxDepth` / `fileBrowserPlus.terminal.maxEntries` | 2 / 500 rows |

## Build and install

Use Node.js 24 and npm for development. The extension requires desktop VS Code 1.96 or later.

```sh
npm ci
npm test
npm run test:extension
npm run package
```

Open the project directory and press **F5** for an Extension Development Host. To install the extension, download the VSIX from [GitHub Releases](https://github.com/lixuanxian/file-browser-plus/releases) or build it in `.local/artifacts/`. In VS Code, choose **Extensions → … → Install from VSIX…** and select the file. The extension ID is `kgraph.file-browser-plus`. The integration runner accepts `VSCODE_EXECUTABLE_PATH` to select another VS Code executable.

If you installed `local-tools.file-browser-plus`, uninstall that copy when switching to `kgraph.file-browser-plus`. Both use the same `fileBrowserPlus.*` settings and command IDs.

If you previously installed File Atlas (`local-tools.file-atlas`), VS Code treats File Browser Plus as a separate extension. Disable the old extension to avoid duplicate commands. To carry over custom settings and keybindings, replace the `fileAtlas.` prefix with `fileBrowserPlus.` in your user or workspace settings and in `keybindings.json`.

Project instructions for Codex, Claude Code and Gemini CLI share the contributor guide in `AGENTS.md`.

## Publish a release

The **Release VSIX** workflow runs the unit and extension-host tests and attaches the versioned VSIX to a GitHub Release.

- **Manual release** — Open **Actions → Release VSIX → Run workflow** and select a branch. The workflow reads the version from that branch's `package.json` and creates the corresponding tag on the selected commit.
- **Tag release** — Push a tag such as `v1.2.3` to release that commit. The VSIX uses the version from the tag. For example, run `git tag v1.2.3` followed by `git push origin v1.2.3`.
