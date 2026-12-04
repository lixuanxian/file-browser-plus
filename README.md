# File Browser Plus

Browse folders, play recordings and inspect data in desktop VS Code. Previews work offline and follow your editor theme. English and Simplified Chinese are included.

Right-click a folder in Explorer and choose **Browse in File Browser Plus**. Click a filename to open it, or choose **Preview File** from its context menu. The Activity Bar tree also shows recursive folder sizes.

## Folder statistics

Use **Stop Scanning** in the sidebar toolbar to pause work, then **Continue Scanning** to resume the retained progress. **Refresh Files** and **Rescan Statistics** force a complete new measurement. Stopping keeps the last complete totals visible; unfinished totals are never presented as complete. If files change while stopped, continuing checks the affected project again.

File changes normally recalculate only affected paths and their ancestors, reusing unchanged subtrees. Local file metadata is measured in the extension host to reduce per-file overhead; provider-backed resources use VS Code's filesystem API. Links are skipped to avoid loops and double counting.

Statistics are cached in VS Code extension storage for the current project (all roots in a multi-root workspace count as one project). Up to **5 projects** are retained, evicting the least recently used. Cached results are fresh for **5 minutes**; older results appear immediately with a cached label while a full scan updates them when the sidebar is visible. Results expire after **24 hours**. File changes and exclusion changes invalidate persisted results, including while automatic refresh is off. A visible sidebar periodically validates results when automatic refresh is enabled. Cache storage is bounded to 24 MiB, and projects exceeding 200,000 entries per root remain available in memory without being persisted. Scan checkpoints are kept for the current window; reopening uses the last complete cached measurement.

## Listen while browsing

Click an audio filename to play it at the bottom of the folder. Click it again to pause, or choose **Open in tab** to continue at the same position. If VS Code prompts for playback in the new tab, press **Play**. Starting another track pauses the previous player. Videos open in their own tab with seeking, volume and fullscreen controls.

![A WAV file playing in the folder browser, with the transport and Open in tab controls visible](docs/images/inline-audio.png)

## Explore a dataset

Open a CSV, TSV, SQLite database, Parquet file or workbook. The grid fills the editor and automatically chooses 50 or 100 rows per page. Search covers every row in the selected table or sheet. In SQLite, select **Full database search** to see matching tables and their result counts.

![Paging through harbor observations, then finding an instrument in a different SQLite table](docs/images/data-browser.gif)

Try the 720 readings in `demo/data/harbor-log.sqlite`. Search for **Echo sounder** and enable full database search to find the instrument in the stations table. SQLite reads ordinary tables in the saved main database. A separate WAL file is outside the preview.

## More previews

| Files | In the preview |
| --- | --- |
| ZIP, 7z, RAR, TAR and compressed TAR | Inspect entry paths, types and uncompressed sizes. The preview accepts archives up to 200 MB (200,000,000 bytes) and lists the first 1,000 entries. |
| Gzip, bzip2, XZ and Zstandard | Inspect a single compressed file and its original size when available. Use `.tar.*`, TGZ, TBZ2, TXZ or TZST for TAR listings. Compressed streams have a 128 MiB expansion limit. |
| PDF and PDF-compatible AI | Scroll continuously, select text, jump to a page, or fit the page or width. |
| JSON | Expand objects and arrays on demand. Files larger than 10 MB open in the text editor. |
| Images, Photoshop, Sketch, Figma, XD | Fit images to the window or inspect their actual size. Design formats use saved composites or embedded previews. |
| Word, PowerPoint, WPS, OpenDocument, Markdown, HTML | Read formatted documents, slides and local assets. Markdown includes a linked contents list. |
| GLB, glTF, OBJ, STL, PLY, FBX | Orbit, zoom and fit the model. |

Archive previews share one tab per VS Code window. Opening another archive replaces the current listing. The extension caches the most recent directory listing in memory for 60 seconds and clears it when you switch archives or the file changes.

Use **Show Properties** for sizes, counts and permissions, or **Open Tree Size in Terminal** for a directory breakdown. The sample guide includes files for each viewer. [Browse the samples](demo/README.md)

## Install or develop

Install the VSIX using **Extensions → … → Install from VSIX…** in VS Code 1.96 or later. [GitHub Releases](https://github.com/lixuanxian/file-browser-plus/releases)

With Node.js 24, run `npm ci`, then `npm test` and `npm run test:extension`. Press **F5** to launch the development host. `npm run package` writes the VSIX to `.local/artifacts/`.

Maintainers can set up GitHub Actions and release a version using the [Marketplace publishing guide](docs/publishing.md).
