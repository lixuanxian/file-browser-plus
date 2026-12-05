# File Browser Plus

Browse folders, play recordings and inspect data in desktop VS Code. Previews work offline and follow your editor theme. English and Simplified Chinese are included.

Right-click a folder in Explorer and choose **Browse in File Browser Plus**. Click a filename to open it, or choose **Preview File** from its context menu. The Activity Bar tree also shows recursive folder sizes.

For a missing or misleading extension, choose **Preview With…** in Explorer, the File Browser Plus tree, the folder browser or an archive listing. Pick the actual format, such as **SQLite** or **TSV**, or choose **Archive** to detect the archive format. The original filename stays visible.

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

Try the 720 readings in `demo/data/harbor-log.sqlite`. Search for **Echo sounder** and enable full database search to find the instrument in the stations table.

SQLite queries each page with `LIMIT` and `OFFSET`. Hosts with built-in SQLite open local databases read-only. Other hosts and filesystem providers use the bundled in-memory reader for the saved main database. Local CSV and TSV files are streamed into a temporary query table. Workbooks index the selected sheet. These tables use the same SQL pagination for browsing and search. Parquet reads the requested row range and builds a query table on the first search. Closing the tab releases its reader and temporary data.

Data grids and archives use a default preview threshold of **200 MB** (200,000,000 bytes). The extension lowers it to about one eighth of the available memory on the extension host when memory is limited. If a file or expanded archive stream exceeds the threshold, choose **Preview Once** to continue that operation. Format-specific decoding limits still apply.

## More previews

### Preview a template with sample data

Right-click an EJS, Handlebars or Mustache file and choose **Preview File**. The first render fills in sample values for common variables, nested properties and lists. Expand **Preview variables** to edit the JSON object, then choose **Render preview**. **Generate sample data** resets the values for the current template. Edits apply to the preview tab only.

Templates render offline in a bounded JavaScript interpreter. Static relative EJS includes and named Handlebars/Mustache partials can use same-format files inside the template folder. Application helpers, runtime-selected partial files and server APIs are outside the preview. Local styles and images in the rendered HTML use the same resource rules as HTML previews.

| Files | In the preview |
| --- | --- |
| ZIP, 7z, RAR, TAR and compressed TAR | Click a file to open it in its usual viewer. Open a nested archive in the same tab and choose **Back to archive** to return one level. |
| Gzip, bzip2, XZ and Zstandard | Click the single file to preview its expanded content. Use `.tar.*`, TGZ, TBZ2, TXZ or TZST for TAR listings. |
| PDF and PDF-compatible AI | Scroll continuously, select text, jump to a page, or fit the page or width. |
| JSON | Expand objects and arrays on demand. Files larger than 10 MB open in the text editor. |
| Images, Photoshop, Sketch, Figma, XD | Fit images to the window or inspect their actual size. Design formats use saved composites or embedded previews. |
| Word, PowerPoint, WPS, OpenDocument, Markdown, HTML | Read formatted documents, slides and local assets. Markdown includes a linked contents list. |
| Office 97–2003 | Read paragraphs in DOC, inspect sheets in XLS, and read slide text in PPT. |
| EML and Outlook MSG | Read message headers and body, and see attachment names. |
| RTF and EPUB | Read styled text and tables. EPUB follows the spine order and offers a chapter index for the first 100 chapters. |
| OFD | View page text, paths, templates and supported raster images. Complex graphics and signature seals may be omitted. |
| draw.io and Visio VSDX | Inspect diagram pages, shapes, labels and connectors. Custom stencils and advanced visual effects may appear simplified. |
| TIFF scans | Flip through pages. Each page is decoded on demand, up to 16 megapixels. |
| Pages, Numbers and Keynote | Read modern iWork text, tables and slide content from single files or directory packages. A saved thumbnail can provide a fallback. |
| GLB, glTF, OBJ, STL, PLY, FBX | Orbit, zoom and fit the model. |

Archive members open read-only, without extracting files to disk. A Markdown image, a CSV link or a template partial can resolve to another file in the same archive. Plain text opens in the VS Code text editor. Open file tabs remain usable after you close the archive listing.

The shared archive tab lists the first 1,000 entries. For local ZIP files the reader seeks directly to the directory and selected members. Standalone streams, compressed TAR data and extracted members are checked as they expand. Encrypted entries and links appear in the listing. If an archive changes, reopen it to browse the updated files.

Use **Show Properties** for sizes, counts and permissions, or **Open Tree Size in Terminal** for a directory breakdown. The sample guide includes files for each viewer. [Browse the samples](demo/README.md)

## Install or develop

Install the VSIX using **Extensions → … → Install from VSIX…** in VS Code 1.96 or later. [GitHub Releases](https://github.com/lixuanxian/file-browser-plus/releases)

With Node.js 24, run `npm ci`, then `npm test` and `npm run test:extension`. Press **F5** to launch the development host. `npm run package` writes the VSIX to `.local/artifacts/`.

Maintainers can set up GitHub Actions and release a version using the [Marketplace publishing guide](docs/publishing.md).
